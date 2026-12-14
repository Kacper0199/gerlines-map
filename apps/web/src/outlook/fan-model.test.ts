import { describe, expect, it } from "vitest";
import {
  fanHorizons,
  forecastSpans,
  headlineForecast,
  isMiss,
  type NetworkDay,
  type NetworkEntity,
  placeAcross,
  rangeHits,
  shareDomain,
  untouchedHits,
} from "./fan-model.ts";

const day = (share: number, range: [number, number] | null): NetworkDay => ({
  day: "2026-10-01",
  share,
  arrivals: 100,
  dayAhead:
    range === null ? null : { low: range[0], median: (range[0] + range[1]) / 2, high: range[1] },
});

describe("the forecast against what happened", () => {
  it("counts a day on the edge of the range as held and leaves days without a forecast out", () => {
    const history = [
      day(0.9, [0.9, 0.95]),
      day(0.89, [0.9, 0.95]),
      day(0.96, [0.9, 0.95]),
      day(0.5, null),
    ];
    expect(history.map(isMiss)).toEqual([false, true, true, false]);
    expect(rangeHits(history)).toEqual({ hits: 1, days: 3 });
  });

  it("counts the untouched weeks only once the history holds them all", () => {
    const on = (date: string, share: number) => ({ ...day(share, [0.8, 0.9]), day: date });
    const weeks = [on("2026-09-27", 0.5), on("2026-09-28", 0.5), on("2026-10-25", 0.85)];
    expect(untouchedHits(weeks)).toEqual({ hits: 1, days: 2 });
    expect(untouchedHits(weeks.slice(0, 2))).toBeNull();
  });

  it("breaks the band at a day without a forecast", () => {
    const history = [day(0.9, null), day(0.9, [0.8, 1]), day(0.9, null), day(0.9, [0.8, 1])];
    expect(forecastSpans(history).map((span) => [span.from, span.days.length])).toEqual([
      [1, 1],
      [3, 1],
    ]);
    expect(forecastSpans([day(0.9, null)])).toEqual([]);
  });

  it("opens the axis to whole steps of five points", () => {
    const domain = shareDomain([0.789, 0.9168]);
    expect(domain.low).toBeCloseTo(0.75);
    expect(shareDomain([0.71, 0.93]).low).toBeCloseTo(0.65);
    expect(domain.high).toBeCloseTo(0.95);
    expect(shareDomain([0.9]).high).toBeGreaterThan(shareDomain([0.9]).low);
    expect(shareDomain([0.99, 1]).high).toBe(1);
  });

  it("gives the forecasts the last fifth and the days everything when there is none", () => {
    expect(placeAcross(0, 2, 0)).toBeCloseTo(0.25);
    expect(placeAcross(1, 2, 1)).toBeCloseTo(0.6);
    expect(placeAcross(2, 2, 1)).toBeCloseTo(1);
    expect(placeAcross(2, 2, 2)).toBeCloseTo(0.9);
  });

  it("speaks of the shown day, else of the day after it, else of the nearest forecast, else of none", () => {
    const near = { horizon: 1, quantiles: [0, 0, 0, 0.5, 0, 0, 0] };
    const tomorrow = { horizon: 2, quantiles: [0, 0, 0, 0.6, 0, 0, 0] };
    const entity = (value: object) => value as unknown as NetworkEntity;
    expect(headlineForecast(entity({ today: near, tomorrow, horizons: [] }))?.horizon).toBe(1);
    expect(headlineForecast(entity({ tomorrow, horizons: [near] }))?.horizon).toBe(2);
    expect(headlineForecast(entity({ tomorrow: null, horizons: [near] }))?.horizon).toBe(1);
    expect(headlineForecast(entity({ tomorrow: null, horizons: [] }))).toBeNull();
    expect(fanHorizons(entity({ horizons: [near, { horizon: 2, quantiles: null }] }))).toHaveLength(
      1,
    );
  });
});
