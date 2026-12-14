import type { TrainForecast } from "@gerlines/schema";
import { describe, expect, it } from "vitest";
import { buildCardModel } from "../model.ts";
import { FIVE_STOPS, MINUTE, T0, testDetail, testStops } from "../test-detail.ts";
import { nextStopForecast } from "./next-stop.ts";

const NOW = T0 + 30 * MINUTE;

const FORECAST: TrainForecast = {
  method: "b1-change",
  fromIndex: 1,
  fromDelayMinutes: 4,
  upperQuantile: 0.8,
  trainedFrom: "2026-08",
  trainedTo: "2026-10",
  sourceName: "piebro/deutsche-bahn-data",
  attribution: "Deutsche Bahn train data, collected and processed by piebro",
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
  ],
};

describe("nextStopForecast", () => {
  it("gives the typical arrival and the 8 in 10 bound as the scheduled time plus the forecast's minutes", () => {
    const forecast = nextStopForecast(buildCardModel(testDetail({ forecast: FORECAST }), NOW));
    expect(forecast).toMatchObject({
      kind: "range",
      stop: "Stendal Hbf",
      typicalMinutes: 5,
      boundMinutes: 8,
      typicalMs: T0 + 45 * MINUTE,
      boundMs: T0 + 48 * MINUTE,
      feed: { ms: T0 + 46 * MINUTE, scheduledMs: T0 + 40 * MINUTE, delayMinutes: 6 },
    });
  });

  it("says none when the forecast leaves the next stop out or there is no forecast, and keeps the feed's time", () => {
    const later = { ...FORECAST, stops: [{ ...FORECAST.stops[0], index: 3, stopsAhead: 2 }] };
    for (const detail of [
      testDetail(),
      testDetail({ forecast: later as TrainForecast }),
      testDetail({ forecast: null }),
    ]) {
      expect(nextStopForecast(buildCardModel(detail, NOW))).toMatchObject({
        kind: "none",
        stop: "Stendal Hbf",
        feed: { ms: T0 + 46 * MINUTE },
      });
    }
  });

  it("has no feed time for a stop the live data does not predict", () => {
    const stops = testStops(FIVE_STOPS).map((stop) =>
      stop.index === 2
        ? { ...stop, predictedArrival: null, predictedDeparture: null, arrivalDelaySeconds: null }
        : stop,
    );
    const forecast = nextStopForecast(
      buildCardModel(testDetail({ stops, forecast: FORECAST }), NOW),
    );
    expect(forecast).toMatchObject({ kind: "range", feed: null, typicalMs: T0 + 45 * MINUTE });
  });

  it("is nothing for a train without realtime data, a cancelled one and one that has arrived", () => {
    const timetable = testDetail({
      stops: testStops(FIVE_STOPS, false),
      delaySeconds: null,
      provenance: { ...testDetail().provenance, kind: "timetable", feedObservedAt: null },
    });
    expect(nextStopForecast(buildCardModel(timetable, NOW))).toBeNull();
    expect(nextStopForecast(buildCardModel(testDetail({ cancelled: true }), NOW))).toBeNull();
    const arrived = testDetail({ progress: { lastPassedIndex: 4, nextIndex: null } });
    expect(nextStopForecast(buildCardModel(arrived, T0 + 110 * MINUTE))).toBeNull();
  });
});
