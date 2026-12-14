// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { changeLocale, copyFor, type Locale, locales } from "@gerlines/i18n";
import { boardCopyFor } from "@gerlines/i18n/board";
import type { TrainForecast } from "@gerlines/schema";
import { ForecastModels } from "@gerlines/schema/forecasts";
import { MODEL_REGISTRY } from "@gerlines/schema/model-registry-file";
import { delayParts, TooltipProvider } from "@gerlines/ui";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boardRow } from "../../../board/fixtures.ts";
import { statusOf } from "../../../board/model.ts";
import { statusWords } from "../../../board/StatusPill.tsx";
import { TrainPanel } from "../card/TrainCard.tsx";
import { buildCardModel } from "../model.ts";
import { MINUTE, T0, testDetail } from "../test-detail.ts";
import { ForecastBlock } from "./ForecastBlock.tsx";
import { FORECAST_ROWS, forecastModel } from "./forecast-model.ts";

const MODELS = ForecastModels.parse({
  models: MODEL_REGISTRY.entries
    .filter(({ id, version }) => id === "e1" && version === 2)
    .map(({ id, version, kind, title, state, sentence, window, gates, shows, inputs }) => ({
      ...{ id, version, kind, title, state, sentence, window, gates },
      shown: shows.length,
      sources: inputs.map((input) => ({ ...input, display: "show", newestKnownAt: null })),
    })),
});

const FORECAST: TrainForecast = {
  method: "b1-change",
  fromIndex: 1,
  fromDelayMinutes: 4,
  upperQuantile: 0.8,
  trainedFrom: "2026-08",
  trainedTo: "2026-10",
  sourceName: "piebro/deutsche-bahn-data",
  attribution:
    "Deutsche Bahn train data, collected and processed by piebro, data from Deutsche Bahn",
  licence: { id: "CC-BY-4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
  stops: [
    {
      index: 2,
      stopsAhead: 1,
      expectedDelayMinutes: 5,
      upperDelayMinutes: 8,
      level: "train",
      runs: 61,
    },
    {
      index: 3,
      stopsAhead: 2,
      expectedDelayMinutes: 3,
      upperDelayMinutes: 7,
      level: "stop",
      runs: 340,
    },
    {
      index: 4,
      stopsAhead: 3,
      expectedDelayMinutes: -1,
      upperDelayMinutes: 4,
      level: "category",
      runs: 9000,
    },
  ],
};

const ANCHORED: TrainForecast = {
  ...FORECAST,
  stops: FORECAST.stops.map((stop, i) =>
    i < 2 ? { ...stop, basis: "feed_plus_spread" as const } : { ...stop, basis: "b1" as const },
  ),
};

const FEED_ONLY: TrainForecast = {
  ...FORECAST,
  stops: FORECAST.stops.map((stop) => ({ ...stop, basis: "feed_plus_spread" as const })),
};

/** Opens the info tip whose name starts with `name` and returns its popup. */
function openInfo(name: RegExp = /^About /): HTMLElement {
  const triggers = screen.getAllByRole("button", { name });
  const trigger = triggers[triggers.length - 1];
  if (!trigger) throw new Error("no info tip");
  fireEvent.click(trigger);
  const popup = document.querySelector<HTMLElement>("[data-slot=info-tip-content]");
  if (!popup) throw new Error("the info tip did not open");
  return popup;
}

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await changeLocale("en", { persist: false });
});

const ON_TIME: TrainForecast = {
  ...FORECAST,
  fromDelayMinutes: 0,
  stops: [
    { ...FORECAST.stops[0], expectedDelayMinutes: 0, upperDelayMinutes: 3 },
    { ...FORECAST.stops[1], expectedDelayMinutes: -2, upperDelayMinutes: 0 },
  ] as TrainForecast["stops"],
};

const FROM_ON_TIME: Readonly<Record<Locale, string>> = {
  en: "On time at Berlin-Spandau",
  de: "Pünktlich in Berlin-Spandau",
  cs: "Včas ve stanici Berlin-Spandau",
  da: "Til tiden i Berlin-Spandau",
  es: "Puntual en Berlin-Spandau",
  fr: "À l’heure à Berlin-Spandau",
  it: "In orario a Berlin-Spandau",
  nl: "Op tijd in Berlin-Spandau",
  pl: "Punktualnie na stacji Berlin-Spandau",
};

describe("the forecast at 0 minutes", () => {
  const model = forecastModel(testDetail({ forecast: ON_TIME }));
  if (!model) throw new Error("no model");

  it("says on time for the delay it starts from and writes 0 min without a sign in the values", () => {
    render(<ForecastBlock forecast={model} />);
    expect(screen.getByText("On time at Berlin-Spandau")).toBeTruthy();
    expect(screen.getByText("0 min, 8 in 10 under +3 min")).toBeTruthy();
    expect(screen.getByText("2 min early, 8 in 10 under 0 min")).toBeTruthy();
    expect(document.body.textContent).not.toContain("+0");
  });

  it.each([...locales])("words the start on time in %s", async (locale) => {
    await changeLocale(locale, { persist: false });
    render(<ForecastBlock forecast={model} />);
    expect(screen.getByText(FROM_ON_TIME[locale])).toBeTruthy();
    expect(document.body.textContent).not.toContain("+0");
  });

  it("writes the next stop's typical 0 min without a sign on the card row and in the range", () => {
    vi.stubGlobal("fetch", async () => new Response("", { status: 500 }));
    render(
      <TooltipProvider>
        <TrainPanel
          state={{ status: "ready", detail: testDetail({ forecast: ON_TIME }) }}
          nowMs={T0 + 30 * MINUTE}
          handlers={{}}
          onClose={() => {}}
        />
      </TooltipProvider>,
    );
    const row = screen.getByRole("button", { name: /^Forecast/ });
    expect(row.textContent).toContain("about 0 min");
    fireEvent.click(row);
    const next = screen.getByRole("region", { name: "Forecast for Stendal Hbf" });
    expect(next.textContent).toMatch(/Typical arrival\d\d:\d\d0 min/);
    expect(document.body.textContent).not.toContain("+0");
  });
});

interface ServedRow {
  readonly seconds: number;
  readonly fromDelayMinutes: number;
  readonly expectedDelayMinutes: number;
  readonly upperDelayMinutes: number;
}

const SERVED = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "../../../../../api/test/fixtures/early-train-forecasts.json"),
    "utf8",
  ),
) as { readonly rows: readonly ServedRow[] };

describe("one early train on a board, on the card and in the forecast the API serves", () => {
  it("has the API's answers for early starts on both sides of a minute", () => {
    expect(SERVED.rows.some((row) => row.fromDelayMinutes === 0)).toBe(true);
    expect(SERVED.rows.some((row) => row.fromDelayMinutes < 0)).toBe(true);
  });

  it.each(SERVED.rows)("reads the same minute in the same words at $seconds s", (row) => {
    const { seconds } = row;
    const board = statusOf(boardRow({ delay: null, delaySeconds: seconds }));
    if (board.kind !== "delay") throw new Error("no delay");
    const words = statusWords(board, boardCopyFor("en"));
    const base = testDetail();
    const detail = testDetail({
      delaySeconds: seconds,
      stops: base.stops.map((stop) => ({
        ...stop,
        arrivalDelaySeconds: stop.arrivalDelaySeconds === null ? null : seconds,
        departureDelaySeconds: stop.departureDelaySeconds === null ? null : seconds,
      })),
      forecast: {
        ...ON_TIME,
        fromDelayMinutes: row.fromDelayMinutes,
        stops: [
          {
            ...FORECAST.stops[0],
            expectedDelayMinutes: row.expectedDelayMinutes,
            upperDelayMinutes: row.upperDelayMinutes,
          },
        ] as TrainForecast["stops"],
      },
    });
    const card = buildCardModel(detail, T0 + 30 * MINUTE);
    const passed = card.stops.find((stop) => stop.index === ON_TIME.fromIndex);
    expect([card.delayMinutes, passed?.departureDelayMinutes]).toEqual([
      board.minutes,
      board.minutes,
    ]);
    const model = forecastModel(detail);
    if (!model) throw new Error("no model");
    expect(model.fromDelayMinutes).toBe(board.minutes);
    render(<ForecastBlock forecast={model} />);
    const shown = delayParts(card.delayMinutes, copyFor("en").delay);
    const cardWords = shown.unit ? `${shown.value} ${shown.unit}` : shown.value;
    expect(words).toBe(board.minutes === 0 ? "On time" : `${-board.minutes} minutes early`);
    const start =
      board.minutes === 0
        ? `${cardWords} at Berlin-Spandau`
        : `From ${cardWords} at Berlin-Spandau`;
    expect(screen.getByText(start)).toBeTruthy();
  });
});

describe("forecastModel", () => {
  it("names each forecast stop from the detail in route order", () => {
    const model = forecastModel(testDetail({ forecast: FORECAST }));
    expect(model?.fromName).toBe("Berlin-Spandau");
    expect(
      model?.rows.map((row) => [row.name, row.expectedMinutes, row.upperMinutes, row.level]),
    ).toEqual([
      ["Stendal Hbf", 5, 8, "train"],
      ["Wolfsburg Hbf", 3, 7, "stop"],
      ["Hannover Hbf", -1, 4, "category"],
    ]);
    expect(model?.more).toBe(0);
  });

  it("keeps each stop's basis, B1 when the API sent none, and names the feed it anchors on", () => {
    const plain = forecastModel(testDetail({ forecast: FORECAST }));
    expect(plain?.rows.map((row) => row.basis)).toEqual(["b1", "b1", "b1"]);
    expect(plain?.feedSourceName).toBeNull();
    expect(plain?.historyRows).toBe(true);
    const mixed = forecastModel(testDetail({ forecast: ANCHORED }));
    expect(mixed?.rows.map((row) => row.basis)).toEqual([
      "feed_plus_spread",
      "feed_plus_spread",
      "b1",
    ]);
    expect(mixed?.feedSourceName).toBe("gtfs.de realtime (free, beta)");
    expect(mixed?.historyRows).toBe(true);
    expect(forecastModel(testDetail({ forecast: FEED_ONLY }))?.historyRows).toBe(false);
  });

  it("is null without a forecast, for a cancelled train and for timetable data", () => {
    expect(forecastModel(testDetail())).toBeNull();
    expect(forecastModel(testDetail({ forecast: null }))).toBeNull();
    expect(forecastModel(testDetail({ forecast: FORECAST, cancelled: true }))).toBeNull();
    const timetable = testDetail({ forecast: FORECAST });
    expect(
      forecastModel({ ...timetable, provenance: { ...timetable.provenance, kind: "timetable" } }),
    ).toBeNull();
  });

  it("keeps the first rows and counts the rest", () => {
    const first = FORECAST.stops[0];
    if (!first) throw new Error("no stop");
    const many = Array.from({ length: FORECAST_ROWS + 2 }, () => first);
    const model = forecastModel(testDetail({ forecast: { ...FORECAST, stops: many } }));
    expect(model?.rows).toHaveLength(FORECAST_ROWS);
    expect(model?.more).toBe(2);
  });
});

describe("ForecastBlock", () => {
  const model = forecastModel(testDetail({ forecast: FORECAST }));
  if (!model) throw new Error("no model");

  it("labels the values as a forecast with method, months, source and licence", () => {
    render(<ForecastBlock forecast={model} />);
    expect(screen.getByRole("heading", { name: "Forecast from history" })).toBeTruthy();
    expect(screen.getByText("From +4 min at Berlin-Spandau")).toBeTruthy();
    expect(screen.getByText("+5 min, 8 in 10 under +8 min")).toBeTruthy();
    expect(screen.getByText("1 min early, 8 in 10 under +4 min")).toBeTruthy();
    expect(screen.getByText("This train")).toBeTruthy();
    expect(screen.getByText("Trains of this kind here")).toBeTruthy();
    expect(screen.queryByText(/^Forecast, not measured\./)).toBeNull();
    openInfo(/^About Forecast from history/);
    const note = screen.getByText(/^Forecast, not measured\./);
    expect(note.textContent).toContain("From runs Aug 2026 to Oct 2026");
    expect(note.textContent).toContain("in the same delay range as this train");
    expect(note.textContent).not.toContain("as late as this one");
    expect(note.textContent).toContain("Method B1");
    expect(note.textContent).toContain(
      "Source Deutsche Bahn train data, collected and processed by piebro",
    );
    expect(screen.getByRole("link", { name: "CC-BY-4.0" }).getAttribute("href")).toBe(
      "https://creativecommons.org/licenses/by/4.0/",
    );
  });

  it("says the typical value is the feed's forecast and the bound adds the spread from history", () => {
    const anchored = forecastModel(testDetail({ forecast: FEED_ONLY }));
    if (!anchored) throw new Error("no model");
    render(<ForecastBlock forecast={anchored} />);
    expect(
      screen.getByRole("heading", { name: "Forecast with a range from history" }),
    ).toBeTruthy();
    expect(screen.getByText("+5 min, 8 in 10 under +8 min")).toBeTruthy();
    expect(screen.getByText("Live forecast, spread of this train")).toBeTruthy();
    expect(screen.getByText("Live forecast, spread of trains of this kind")).toBeTruthy();
    expect(screen.queryByText("This train")).toBeNull();
    openInfo();
    const note = screen.getByText(/^Forecast, not measured\./);
    expect(note.textContent).toContain(
      "The typical value is the arrival delay the live data from gtfs.de realtime (free, beta) predicts",
    );
    expect(note.textContent).toContain(
      "The 8 in 10 bound adds the spread of runs Aug 2026 to Oct 2026",
    );
    expect(note.textContent).toContain("came closer than method B1 in a live check");
    expect(note.textContent).not.toContain("At stops without a live forecast");
    expect(note.textContent).not.toContain("beat the current delay carried forward");
    expect(note.textContent).toContain("Source Deutsche Bahn train data");
  });

  it("marks the stops without a live forecast when the bases mix", () => {
    const mixed = forecastModel(testDetail({ forecast: ANCHORED }));
    if (!mixed) throw new Error("no model");
    render(<ForecastBlock forecast={mixed} />);
    expect(screen.getByText("Live forecast, spread of this train")).toBeTruthy();
    expect(screen.getByText("Live forecast, spread of trains of this kind here")).toBeTruthy();
    expect(screen.getByText("Trains of this kind")).toBeTruthy();
    openInfo();
    expect(screen.getByText(/^Forecast, not measured\./).textContent).toContain(
      "At stops without a live forecast, both values come from those runs.",
    );
  });

  it("reads in German and Polish", async () => {
    await changeLocale("de", { persist: false });
    const { unmount } = render(<ForecastBlock forecast={model} />);
    expect(screen.getByRole("heading", { name: "Prognose aus der Historie" })).toBeTruthy();
    expect(screen.getByText("+5 min, 8 von 10 unter +8 min")).toBeTruthy();
    openInfo(/^Erklärung: /);
    expect(screen.getByText(/^Prognose, nicht gemessen\./).textContent).toContain(
      "Quelle Zugdaten der Deutschen Bahn, gesammelt und aufbereitet von piebro",
    );
    unmount();
    await changeLocale("pl", { persist: false });
    const polish = render(<ForecastBlock forecast={model} />);
    expect(screen.getByRole("heading", { name: "Prognoza z historii" })).toBeTruthy();
    expect(screen.getByText("+5 min, 8 na 10 poniżej +8 min")).toBeTruthy();
    openInfo(/^Wyjaśnienie: /);
    expect(screen.getByText(/^Prognoza, nie pomiar\./).textContent).toContain(
      "Źródło Dane pociągów Deutsche Bahn, zebrane i przetworzone przez piebro",
    );
    polish.unmount();
  });

  it("reads the feed basis in German and Polish", async () => {
    const anchored = forecastModel(testDetail({ forecast: ANCHORED }));
    if (!anchored) throw new Error("no model");
    await changeLocale("de", { persist: false });
    const { unmount } = render(<ForecastBlock forecast={anchored} />);
    expect(
      screen.getByRole("heading", { name: "Prognose mit Spanne aus der Historie" }),
    ).toBeTruthy();
    expect(screen.getByText("Live-Prognose, Streuung dieses Zuges")).toBeTruthy();
    openInfo(/^Erklärung: /);
    const german = screen.getByText(/^Prognose, nicht gemessen\./).textContent;
    expect(german).toContain("die die Echtzeitdaten von gtfs.de realtime (free, beta)");
    expect(german).toContain(
      "An Halten ohne Live-Prognose stammen beide Werte aus diesen Fahrten.",
    );
    unmount();
    await changeLocale("pl", { persist: false });
    render(<ForecastBlock forecast={anchored} />);
    expect(screen.getByRole("heading", { name: "Prognoza z zakresem z historii" })).toBeTruthy();
    expect(screen.getByText("Prognoza na żywo, rozrzut tego pociągu")).toBeTruthy();
    openInfo(/^Wyjaśnienie: /);
    const polish = screen.getByText(/^Prognoza, nie pomiar\./).textContent;
    expect(polish).toContain("które dane na żywo z gtfs.de realtime (free, beta) przewidują");
    expect(polish).toContain(
      "Na stacjach bez prognozy na żywo obie wartości pochodzą z tych kursów.",
    );
  });

  it("shows the attribution the API sent for a source it has no translation of", async () => {
    await changeLocale("de", { persist: false });
    const other = { ...model, sourceName: "other/set", attribution: "Other data, CC BY 4.0" };
    render(<ForecastBlock forecast={other} />);
    openInfo(/^Erklärung: /);
    expect(screen.getByText(/^Prognose, nicht gemessen\./).textContent).toContain(
      "Quelle Other data, CC BY 4.0.",
    );
  });

  function card(detail = testDetail()) {
    return render(
      <TooltipProvider>
        <TrainPanel
          state={{ status: "ready", detail }}
          nowMs={T0 + 30 * MINUTE}
          handlers={{}}
          onClose={() => {}}
        />
      </TooltipProvider>,
    );
  }

  it("is a row of the card that says the typical delay at the next stop and opens the next stop's range, then the further stops", () => {
    card(testDetail({ forecast: FORECAST }));
    const row = screen.getByRole("button", { name: /^Forecast/ });
    expect(row.textContent).toContain("about +5 min");
    expect(screen.queryByRole("region", { name: "Forecast from history" })).toBeNull();
    fireEvent.click(row);
    const next = screen.getByRole("region", { name: "Forecast for Stendal Hbf" });
    expect(next.textContent).toContain("By realtime data");
    expect(next.textContent).toContain("09:46");
    expect(next.textContent).toContain("Typical arrival09:45+5 min");
    expect(next.textContent).toContain("8 in 10 arrive by09:48+8 min");
    expect(next.textContent).not.toContain("This train");
    expect(openInfo(/^About Forecast for Stendal Hbf/).textContent).toContain("This train");
    expect(screen.getByRole("region", { name: "Forecast from history" })).toBeTruthy();
  });

  const registry = (answer: () => Response) => vi.stubGlobal("fetch", async () => answer());

  it("leaves the chances out while the registry cannot be read", async () => {
    registry(() => new Response("", { status: 500 }));
    card(testDetail({ forecast: FORECAST }));
    fireEvent.click(screen.getByRole("button", { name: /^Forecast/ }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(document.querySelector("[data-slot=forecast-chance]")).toBeNull();
  });

  it("gives the chances the state of the registry and the days it was tested on", async () => {
    registry(() => Response.json(MODELS));
    card(testDetail({ forecast: FORECAST }));
    fireEvent.click(screen.getByRole("button", { name: /^Forecast/ }));
    await screen.findByText("Collecting");
    const chances = [...document.querySelectorAll("[data-slot=forecast-chance]")].map(
      (line) => line.textContent,
    );
    expect(chances).toEqual(["Chance of a late arrivalCollecting"]);
    expect(screen.queryByText(/^These chances would come from a table/)).toBeNull();
    const info = openInfo(/^About Forecast for Stendal Hbf/);
    expect(info.textContent).toContain("Chance of 6 min or more late");
    expect(info.textContent).toContain("Until every check has passed, no number is shown.");
  });

  it("says there is no range for the next stop when the forecast leaves it out, and still what the live data expects", () => {
    card();
    const row = screen.getByRole("button", { name: /^Forecast/ });
    expect(row.textContent).toContain("No delay range");
    fireEvent.click(row);
    const next = screen.getByRole("region", { name: "Forecast for Stendal Hbf" });
    expect(next.querySelector("[data-slot=forecast-none]")).toBeNull();
    expect(
      openInfo(/^About Forecast for Stendal Hbf/).querySelector("[data-slot=forecast-none]")
        ?.textContent,
    ).toMatch(/^No range for this stop\./);
    expect(next.textContent).toContain("By realtime data");
    expect(next.textContent).not.toContain("Typical arrival");
    expect(screen.queryByRole("region", { name: "Forecast from history" })).toBeNull();
  });

  it("has no forecast row for a train without realtime data or a cancelled one", () => {
    const timetable = testDetail({
      delaySeconds: null,
      provenance: { ...testDetail().provenance, kind: "timetable", feedObservedAt: null },
    });
    const first = card(timetable);
    expect(screen.queryByRole("button", { name: /^Forecast/ })).toBeNull();
    first.unmount();
    card(testDetail({ cancelled: true, forecast: FORECAST }));
    expect(screen.queryByRole("button", { name: /^Forecast/ })).toBeNull();
  });

  it("words the next stop's forecast in German and Polish", async () => {
    registry(() => Response.json(MODELS));
    await changeLocale("de", { persist: false });
    const de = card(testDetail({ forecast: FORECAST }));
    fireEvent.click(screen.getByRole("button", { name: /^Prognose/ }));
    expect(screen.getByRole("region", { name: "Prognose für Stendal Hbf" }).textContent).toContain(
      "8 von 10 kommen bis",
    );
    de.unmount();
    await changeLocale("pl", { persist: false });
    card(testDetail({ forecast: FORECAST }));
    fireEvent.click(screen.getByRole("button", { name: /^Prognoza/ }));
    expect(
      screen.getByRole("region", { name: "Prognoza dla stacji Stendal Hbf" }).textContent,
    ).toContain("8 na 10 przyjeżdża do");
    expect(await screen.findAllByText("Zbieramy dane")).toHaveLength(1);
  });
});
