import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  TrackRecord,
  WEATHER_DELAY_LABEL,
  WeatherDelay,
  WeatherDelayFile,
  WeatherDelayStatement,
} from "./forecasts.ts";
import { registryEntry } from "./model-registry-file.ts";

const HEAT = {
  id: "DE.long_distance.temperature.9",
  scope: "DE",
  group: "long_distance",
  variable: "temperature",
  unit: "°C",
  bin: { index: 9, label: "30 and above" },
  reference: { index: 5, label: "10 to 15" },
  outcome: "late6",
  difference: { estimate: 11.6, low: 7.4, high: 15.7 },
  blocks: { low: 4.8, high: 16.2 },
  paired: { estimate: 9.4, low: 4.7, high: 14.1, blockLow: 1.6, blockHigh: 13.5 },
  holmP: 1.3e-6,
  counts: {
    planned: 64264,
    observed: 56163,
    days: 63,
    effectiveDays: 29,
    spells: 16,
    episodes: 6,
    effectiveEpisodes: 2.27,
  },
  referenceCounts: { observed: 444490, days: 296 },
  sentence: `In hours with 30 °C or more at the nearest DWD station, 11.6 more in 100 long-distance arrivals were 6 or more minutes late than in hours with 10 to 15 °C at the same time of day, weekday type and half month. ${WEATHER_DELAY_LABEL}`,
};

const SOURCE = {
  id: "dwd-cdc-observations",
  name: "DWD Climate Data Center station observations",
  licence: { id: "CC-BY-4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
  attribution: "Based on data from Deutscher Wetterdienst, own elements added",
  link: "https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/",
  display: "show",
  newestKnownAt: null,
};

function unavailable() {
  return {
    available: false,
    reason: "artefact_missing",
    model: registryEntry("weather-delay", 1),
    method: null,
    window: null,
    rows: null,
    stations: null,
    statements: [],
    notShown: null,
    sources: [SOURCE],
    artefact: null,
  };
}

describe("forecast contracts", () => {
  it("hold a weather statement to the numbers of the method note and nothing else", () => {
    expect(WeatherDelayStatement.parse(HEAT)).toEqual(HEAT);
    expect(WeatherDelayStatement.safeParse({ ...HEAT, adjustedShare: 0.58 }).success).toBe(false);
    expect(
      WeatherDelayStatement.safeParse({
        ...HEAT,
        difference: { ...HEAT.difference, estimate: "11.6" },
      }).success,
    ).toBe(false);
    expect(WeatherDelayStatement.safeParse({ ...HEAT, outcome: "late16" }).success).toBe(false);
  });

  it("refuse an artefact of another format or with another label", () => {
    const shape = WeatherDelayFile.shape;
    expect(shape.format.safeParse("gerlines-e1").success).toBe(false);
    expect(shape.label.safeParse("An association in past data.").success).toBe(false);
  });

  it("let an unavailable answer carry the registry entry and its sources but no number", () => {
    expect(WeatherDelay.safeParse(unavailable()).success).toBe(true);
    expect(WeatherDelay.safeParse({ ...unavailable(), statements: [HEAT] }).success).toBe(false);
    expect(WeatherDelay.safeParse({ ...unavailable(), reason: null }).success).toBe(false);
    expect(
      WeatherDelay.safeParse({
        ...unavailable(),
        rows: { planned: 1, observed: 1, cancelled: 0 },
      }).success,
    ).toBe(false);
  });

  it("refuse a statement the registry does not list or an entry that may not be shown", () => {
    const entry = registryEntry("weather-delay", 1);
    const answer = {
      ...unavailable(),
      available: true,
      reason: null,
      method: {
        outcome: "late6",
        outcomeSeconds: 360,
        unit: "more late arrivals per 100 arrivals",
        strata: "half-month",
        replicates: 400,
        seed: 20261112,
        blockDays: 7,
        placeboShiftDays: 28,
        withoutTimetableChange: false,
        germanyOnly: false,
      },
      window: { firstDay: "2025-11-03", lastDay: "2026-10-31", days: 363, daysLeftOut: [] },
      rows: { planned: 59820013, observed: 57291425, cancelled: 2398983 },
      stations: { stations: 616, evaNumbers: 653, perLand: 40 },
      notShown: { primary: [], exploratory: [] },
      artefact: {
        format: "gerlines-weather-delay",
        formatVersion: 1,
        sha256: "0123456789abcdef".repeat(4),
        inputs: ["curves/curves.csv", "curves/run.json", "plan/plan.json"].map((file) => ({
          file,
          bytes: 1,
          sha256: "0123456789abcdef".repeat(4),
        })),
      },
      statements: [HEAT],
    };
    expect(WeatherDelay.safeParse(answer).success).toBe(true);
    const snow = { ...HEAT, id: "DE.long_distance.snow.2" };
    expect(WeatherDelay.safeParse({ ...answer, statements: [snow] }).success).toBe(false);
    const collecting = { ...entry, state: "collecting", shows: [] };
    expect(WeatherDelay.safeParse({ ...answer, model: collecting }).success).toBe(false);
  });

  it("hold the track record to collecting, each producer to its id, state, gates, sentence and sources", () => {
    const e1 = registryEntry("e1", 1);
    if (!e1) throw new Error("no e1");
    const producer = {
      id: e1.id,
      version: e1.version,
      state: e1.state,
      gates: e1.gates,
      sentence: e1.sentence,
      sources: [SOURCE],
    };
    expect(TrackRecord.safeParse({ state: "collecting", producers: [producer] }).success).toBe(
      true,
    );
    expect(TrackRecord.safeParse({ state: "shown", producers: [producer] }).success).toBe(false);
    for (const extra of [{ window: e1.window }, { artefact: e1.artefact }, { title: e1.title }]) {
      const more = { state: "collecting", producers: [{ ...producer, ...extra }] };
      expect(TrackRecord.safeParse(more).success, Object.keys(extra)[0]).toBe(false);
    }
  });

  it("keep their JSON Schemas", async () => {
    const schemas = Object.fromEntries(
      Object.entries({ WeatherDelay, TrackRecord, WeatherDelayFile }).map(([name, schema]) => [
        name,
        z.toJSONSchema(schema, { io: "output" }),
      ]),
    );
    await expect(`${JSON.stringify(schemas, null, 2)}\n`).toMatchFileSnapshot(
      "./__snapshots__/forecasts.schema.json.snap",
    );
  });
});
