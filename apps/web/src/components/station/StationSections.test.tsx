// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axeViolations } from "../../../test/helpers/axe.ts";
import { initialState, useAppStore } from "../../state/store.ts";
import { configureApiPresent } from "../../state/world-clock.ts";
import { PunctualitySection } from "./PunctualitySection.tsx";
import { StationSections } from "./StationSections.tsx";

const AT = "2026-11-13T15:00:00.000Z";
const STATION = {
  id: "4eda9b92-2ddf-5610-b59b-ed665a8b2610",
  name: "Köln Hbf",
  lon: 6.95,
  lat: 50.94,
  eva: 8000207,
  dhid: null,
  lines: ["RE1", "S11"],
  linesOmitted: 3,
  trainsToday: 1207,
};
const coverage = {
  filledBy: "replay",
  live: false,
  from: "2026-11-12T00:00:00.000Z",
  to: AT,
  covered: true,
  reason: null,
};
const base = { at: AT, sources: [], coverage };

const person = {
  neutral: true,
  causeCode: "external.emergency",
  eva: 9999999,
  train: { category: "RE", number: "990001", line: "901" },
  scheduledAt: AT,
  sourceId: "db-iris",
};
const signal = {
  ...person,
  neutral: false,
  kind: "delay_cause",
  causeCode: "infrastructure.signal",
  endedAt: null,
  train: { category: "RE", number: "990002", line: "901" },
};

let asked: string[] = [];
let answers: Record<string, object> = {};

beforeEach(async () => {
  await changeLocale("en");
  asked = [];
  answers = {};
  useAppStore.setState(initialState());
  useAppStore.setState(({ status }) => ({
    status: { ...status, state: "recorded", dataTimeMs: Date.parse(AT) + 60_000 },
  }));
  vi.stubGlobal("fetch", async (input: string) => {
    asked.push(input);
    const part = Object.keys(answers).find((name) => input.includes(`/${name}`));
    return part ? new Response(JSON.stringify(answers[part])) : new Response("{}", { status: 503 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  configureApiPresent();
});

describe("the sections of the station card", () => {
  it("ask for the time of the map and no forecast for a recorded day", async () => {
    render(<StationSections station={STATION} />);
    await vi.waitFor(() => expect(asked.length).toBeGreaterThanOrEqual(4));
    expect(asked.find((url) => url.includes("/warnings"))).toContain(`at=${AT}`);
    expect(asked.find((url) => url.includes("/weather"))).toContain(`hour=${AT}`);
    expect(asked.some((url) => url.includes("/forecast"))).toBe(false);
    expect(screen.queryByText(/a recorded day has none/)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Next 24 hours" })).toBeNull();
    await vi.waitFor(() =>
      expect(screen.getByRole("button", { name: "Why there is no forecast" })).toBeTruthy(),
    );
  });

  it("ask for the forecast while the map is live, whatever time the device's clock says", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse(AT) + 6 * 3_600_000);
    try {
      useAppStore.setState(({ status }) => ({ status: { ...status, state: "live" } }));
      render(<StationSections station={STATION} />);
      await vi.waitFor(() => expect(asked.some((url) => url.includes("/forecast"))).toBe(true));
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["2026-12-11T10:00:00.000Z", false],
    [AT, true],
  ])("show a forecast strip whose hours start at %s: %s", async (first, shown) => {
    useAppStore.setState(({ status }) => ({ status: { ...status, state: "live" } }));
    const hour = (time: string) => ({
      time,
      temperatureC: 4,
      precipitationMm: 0,
      precipitationProbabilityPct: 0,
      windMS: 2,
      windDirectionDeg: 180,
      gustMS: 5,
      cloudCoverPct: 50,
      significantWeather: null,
    });
    answers = {
      forecast: {
        at: first,
        status: "ok",
        hours: [hour(first)],
        sources: [],
      },
    };
    render(<StationSections station={STATION} />);
    await vi.waitFor(() => expect(asked.some((url) => url.includes("/forecast"))).toBe(true));
    await vi.waitFor(() =>
      expect(screen.queryByRole("button", { name: "Why there is no forecast" }) === null).toBe(
        shown,
      ),
    );
  });

  it("count reported causes and never an emergency", async () => {
    answers = {
      notices: {
        ...base,
        window: { from: AT, to: "2026-11-13T21:00:00.000Z" },
        notices: [person, person, signal],
        truncated: false,
      },
    };
    render(<StationSections station={STATION} />);
    expect(await screen.findByText("Signal fault")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Delay reasons/ }).textContent).toContain("1 train");
    expect(screen.queryByText("Emergency operation")).toBeNull();
  });

  it("say that nothing was recorded instead of that nothing happened", async () => {
    answers = {
      warnings: { ...base, warnings: [], coverage: { ...coverage, from: null, to: null } },
      facilities: { ...base, facilities: [] },
    };
    render(<StationSections station={STATION} />);
    expect(await screen.findByText(/No warnings were recorded for this time/)).toBeTruthy();
    expect(screen.getByText("No lift or escalator of this station is in the data.")).toBeTruthy();
  });

  it("have no axe violations, with the hours of the week filled", async () => {
    const hours = Array.from({ length: 24 }, (_, hour) =>
      hour < 5 ? null : { share: 0.8, arrivals: 20 },
    );
    const { container } = render(
      <>
        <StationSections station={STATION} />
        <PunctualitySection week={{ phase: "ready", days: [{ day: "2026-11-12", hours }] }} />
      </>,
    );
    expect(await axeViolations(container)).toEqual([]);
  });

  it("read the hours of the week with the arrow keys", async () => {
    const hours = Array.from({ length: 24 }, (_, hour) =>
      hour === 8 ? { share: 0.75, arrivals: 20 } : null,
    );
    render(<PunctualitySection week={{ phase: "ready", days: [{ day: "2026-11-12", hours }] }} />);
    await userEvent.click(screen.getByRole("button", { name: /Punctuality here/ }));
    screen.getByRole("application").focus();
    expect(await screen.findByText(/Thursday.*8:00 to 9:00: 75% of 20 arrivals/)).toBeTruthy();
    await userEvent.keyboard("{ArrowRight}");
    expect(await screen.findByText(/9:00 to 10:00: no arrivals recorded/)).toBeTruthy();
  });

  it("list the lines with the count of those left out", () => {
    render(<StationSections station={STATION} />);
    const lines = document.querySelector("[data-slot=station-lines]");
    expect(lines?.textContent).toContain("RE1");
    expect(lines?.textContent).toContain("and 3 more, not named by the source");
    expect(lines?.textContent).toContain("RE, IRE, MEX");
  });
});

const statusBody = (at: string) => ({
  at,
  live: { confirmedAt: null, frameAgeSeconds: null, staleAfterSeconds: 30, state: "down" },
  sources: [],
});

describe("the sections with the live data out from the first load", () => {
  let statusUp = true;

  beforeEach(() => {
    statusUp = true;
    configureApiPresent({ monotonic: () => 20_000 });
    useAppStore.setState({ status: { ...initialState().status, state: "error" } });
    vi.stubGlobal("fetch", async (input: string) => {
      asked.push(input);
      if (input === "/api/v1/status") {
        return statusUp
          ? new Response(JSON.stringify(statusBody("2026-11-13T15:00:40Z")))
          : new Response("{}", { status: 503 });
      }
      return new Response("{}", { status: 503 });
    });
  });

  it("ask for the API's present once the map's instant does not come", async () => {
    render(<StationSections station={STATION} />);
    await vi.waitFor(() =>
      expect(asked.find((url) => url.includes("/warnings"))).toContain(`at=${AT}`),
    );
  });

  it("say the time is not known when the API cannot name it, and Try again asks", async () => {
    statusUp = false;
    render(<StationSections station={STATION} />);
    expect(await screen.findByText("The time on the map is not known")).toBeTruthy();
    expect(asked.some((url) => url.includes("/warnings"))).toBe(false);
    statusUp = true;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await vi.waitFor(() =>
      expect(asked.find((url) => url.includes("/warnings"))).toContain(`at=${AT}`),
    );
  });
});
