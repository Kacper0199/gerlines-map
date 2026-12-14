// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import {
  FORECAST_MODELS_PATH,
  ForecastModels,
  WEATHER_DELAY_PATH,
} from "@gerlines/schema/forecasts";
import { MODEL_REGISTRY } from "@gerlines/schema/model-registry-file";
import {
  DISRUPTION_DURATION_PATH,
  NETWORK_OUTLOOK_PATH,
  TRANSFER_SUCCESS_PATH,
} from "@gerlines/schema/outlooks";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axeViolations } from "../../test/helpers/axe.ts";
import { initialState, useAppStore } from "../state/store.ts";
import durations from "./fixtures/durations.json" with { type: "json" };
import network from "./fixtures/network.json" with { type: "json" };
import transfer from "./fixtures/transfer.json" with { type: "json" };
import weather from "./fixtures/weather.json" with { type: "json" };
import OutlookView from "./OutlookView.tsx";
import RecordView from "./RecordView.tsx";

const models = ForecastModels.parse({
  models: MODEL_REGISTRY.entries
    .filter(
      (entry) =>
        !MODEL_REGISTRY.entries.some(
          (other) => other.id === entry.id && other.version > entry.version,
        ),
    )
    .map(({ id, version, kind, title, state, sentence, window, gates, shows, inputs }) => ({
      id,
      version,
      kind,
      title,
      state,
      sentence,
      window,
      gates,
      shown: shows.length,
      sources: inputs.map((input) => ({ ...input, display: "show", newestKnownAt: null })),
    })),
});

const ANSWERS: Record<string, unknown> = {
  [NETWORK_OUTLOOK_PATH]: network,
  [DISRUPTION_DURATION_PATH]: durations,
  [WEATHER_DELAY_PATH]: weather,
  [TRANSFER_SUCCESS_PATH]: transfer,
  [FORECAST_MODELS_PATH]: models,
};

function stub(answers: Record<string, unknown> = ANSWERS, status = 200) {
  vi.stubGlobal("fetch", async (input: string) => {
    const body = answers[input.split("?")[0] ?? ""];
    return new Response(JSON.stringify(body ?? {}), { status: body === undefined ? 503 : status });
  });
}

beforeEach(async () => {
  await changeLocale("en");
  useAppStore.setState(initialState());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the outlook", () => {
  it("shows the forecast with its range, names the day it is for and counts the misses", async () => {
    stub();
    const { container } = render(<OutlookView tables={false} />);
    const germany = network.entities[0];
    const median = await screen.findByTestId("fan-median");
    const expected = germany?.horizons[0]?.quantiles?.[3] ?? 0;
    expect(median.textContent).toBe((Math.round(expected * 1000) / 10).toFixed(1));
    expect(screen.getByRole("heading", { name: "The network on 1 November 2026" })).toBeTruthy();
    const misses = (germany?.history ?? []).filter(
      (day) => day.dayAhead && (day.share < day.dayAhead.low || day.share > day.dayAhead.high),
    );
    expect(container.querySelectorAll('circle[data-miss="true"]')).toHaveLength(misses.length);
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === "P" &&
          (element.textContent ?? "").startsWith(
            `The range held the outcome on ${12 - misses.length} of the last 12 days.`,
          ),
      ),
    ).toBeTruthy();
    await screen.findByRole("heading", { name: "Signal fault" });
    expect(await axeViolations(container)).toEqual([]);
  });

  it("draws the days when no forecast may be shown, also where none was made the day before", async () => {
    const bare = {
      ...network,
      entities: network.entities.map((entity) => ({
        ...entity,
        today: null,
        tomorrow: null,
        lastObserved: null,
        horizons: [],
        history: entity.history.map((day) => ({ ...day, dayAhead: null })),
      })),
    };
    stub({ ...ANSWERS, [NETWORK_OUTLOOK_PATH]: bare });
    const { container } = render(<OutlookView tables={false} />);
    expect(await screen.findByText(/There is no forecast to show from this day on/)).toBeTruthy();
    expect(container.querySelector('[data-slot="forecast-band"]')).toBeNull();
    expect(screen.queryByText(/The range held the outcome/)).toBeNull();
  });

  it("words the durations as history and swaps the curve when another cause is chosen", async () => {
    stub();
    const user = userEvent.setup();
    render(<OutlookView tables={false} />);
    await screen.findByRole("heading", { name: "Signal fault" });
    expect(screen.getByText(/This is history, not a forecast/)).toBeTruthy();
    expect(screen.getByText("Causes that involve persons are left out by rule.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Construction work/ }));
    expect(screen.getByRole("heading", { name: "Construction work" })).toBeTruthy();
  });

  it("shows the third train reading for the other stations only, looking back", async () => {
    stub();
    const { container } = render(<OutlookView tables={false} />);
    await screen.findByRole("heading", { name: "Signal fault" });
    expect(screen.getByRole("heading", { name: "Other stations, looking back" })).toBeTruthy();
    expect(screen.getByText(/Only at 573 stations outside the 40 busiest/)).toBeTruthy();
    cleanup();
    const elsewhere = {
      ...durations,
      thirdTrain: { ...durations.thirdTrain, applies: false },
      classes: durations.classes.map((entry) => ({ ...entry, afterThirdTrain: null })),
    };
    stub({ ...ANSWERS, [DISRUPTION_DURATION_PATH]: elsewhere });
    render(<OutlookView tables={false} />);
    await screen.findByRole("heading", { name: "Signal fault" });
    expect(container.querySelector('[data-slot="third-train"]')).toBeNull();
    expect(screen.queryByText("Other stations, looking back")).toBeNull();
  });

  it("answers a transfer, says when a cell is not shown and prints how the cells did on both tests", async () => {
    stub();
    const user = userEvent.setup();
    render(<OutlookView tables={false} />);
    const cell = transfer.table.cells.find((item) => item.size === "large");
    const chance = await screen.findByTestId("transfer-chance");
    expect(chance.textContent).toBe((Math.round((cell?.chance[6] ?? 0) * 1000) / 10).toFixed(1));
    expect(screen.getByText(/1\.84 points apart on average .* 2\.30 points/)).toBeTruthy();
    expect(screen.getByText(/48 of the 248 combinations/)).toBeTruthy();
    const arriving = screen.getByRole("radiogroup", { name: "Arriving train" });
    await user.click(within(arriving).getByRole("radio", { name: "S-Bahn" }));
    expect(screen.queryByTestId("transfer-chance")).toBeNull();
    expect(screen.getByText(/No chance is shown here/)).toBeTruthy();
  });

  it("folds how every figure was computed, and the sources, into one disclosure at the end of the tab", async () => {
    stub();
    const { container } = render(<OutlookView tables={false} />);
    await screen.findByRole("heading", { name: "Signal fault" });
    expect(container.querySelectorAll("[data-slot=method]")).toHaveLength(0);
    const methods = [
      ...container.querySelectorAll<HTMLDetailsElement>("[data-slot=outlook-methods]"),
    ];
    expect(methods).toHaveLength(1);
    const [method] = methods;
    if (!method) throw new Error("no method disclosure");
    expect(method.open).toBe(false);
    expect(container.lastElementChild?.lastElementChild).toBe(method);
    expect(container.querySelectorAll("[data-slot=forecast-sources]").length).toBe(
      method.querySelectorAll("[data-slot=forecast-sources]").length,
    );
    expect(method.textContent).toContain("Sources: ");
    const held = method.textContent ?? "";
    for (const fact of [
      "The newest forecast starts from",
      "points on average over",
      "48 of the 248 combinations",
      "A cancelled train counts as a missed transfer.",
      "at the same time of day, weekday type and half month",
      "Completed disruptions from",
      "It is not how long the fault itself lasted.",
      "Only at 573 stations",
    ]) {
      expect(held).toContain(fact);
    }
  });

  it("offers each chart as a table", async () => {
    stub();
    render(<OutlookView tables />);
    expect(
      await screen.findByRole("table", { name: /Forecasts against what happened/ }),
    ).toBeTruthy();
    expect(await screen.findByRole("table", { name: /How long disruptions/ })).toBeTruthy();
    expect(await screen.findByRole("table", { name: /Weather and delay/ })).toBeTruthy();
  });

  it("says calmly that a server has no forecast files, without a retry", async () => {
    vi.stubGlobal(
      "fetch",
      async () => new Response(JSON.stringify({ error: "not_configured" }), { status: 503 }),
    );
    render(<OutlookView tables={false} />);
    expect(await screen.findAllByText(/This server has no forecast files/)).toHaveLength(4);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("says why an answer holds no number", async () => {
    const withheld = {
      ...durations,
      available: false,
      reason: "registry_mismatch",
      classes: [],
      notShown: [],
    };
    stub({ ...ANSWERS, [DISRUPTION_DURATION_PATH]: withheld });
    render(<OutlookView tables={false} />);
    expect(await screen.findByText(/not the one that was tested/)).toBeTruthy();
  });
});

describe("the track record", () => {
  it("names every producer with its state and shows the failed checks openly", async () => {
    stub();
    const { container } = render(<RecordView />);
    await screen.findByRole("heading", { name: "One line, one day ahead" });
    expect(container.querySelectorAll("[data-model]")).toHaveLength(models.models.length);
    for (const model of models.models) {
      const card = container.querySelector(`[data-model="${model.id}"]`) as HTMLElement;
      const failed = model.gates.some((gate) => gate.result === "failed");
      expect(card.querySelector('[data-result="failed"]') !== null).toBe(failed);
      const described = card.querySelector("[data-slot=info-tip-trigger]") !== null;
      expect(described || card.querySelector('h4[lang="en"]') !== null).toBe(true);
      expect(card.querySelector("[data-result=passed] .sr-only")?.textContent ?? "Passed").toBe(
        "Passed",
      );
    }
    const failed = screen.getByRole("region", { name: "Failed and not shown" });
    expect(within(failed).getAllByText("Not shown").length).toBeGreaterThan(0);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("opens a test report at its start with the focus on the report, not on its last link", async () => {
    stub();
    render(<RecordView />);
    await screen.findByRole("heading", { name: "One line, one day ahead" });
    const [button] = document.querySelectorAll<HTMLElement>("[data-slot=record-report]");
    button?.click();
    const popup = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-report]");
      if (found === null) throw new Error("no report");
      return found;
    });
    await waitFor(() => expect(document.activeElement).toBe(popup));
    expect(popup.scrollTop).toBe(0);
    const rows = [...popup.querySelectorAll("[data-slot=report-rows] li")].map(
      (row) => row.textContent ?? "",
    );
    expect(rows.length).toBeGreaterThan(1);
    expect(popup.textContent).not.toMatch(/;|\b\d{4}-\d{2}-\d{2}\b|[\s(]-\d/);
  });

  it("stands without the network's file, and says so when the list cannot be read", async () => {
    stub({ [FORECAST_MODELS_PATH]: models });
    render(<RecordView />);
    await screen.findByRole("heading", { name: "One line, one day ahead" });
    expect(screen.queryByText("The day ahead for Germany, day by day")).toBeNull();
    cleanup();
    stub({});
    render(<RecordView />);
    expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("speaks German and Polish", async () => {
    stub();
    for (const [locale, title] of [
      ["de", "Durchgefallen und nicht gezeigt"],
      ["pl", "Niezaliczone i niepokazywane"],
    ] as const) {
      await changeLocale(locale);
      render(<RecordView />);
      expect(await screen.findByRole("region", { name: title })).toBeTruthy();
      cleanup();
    }
  });
});
