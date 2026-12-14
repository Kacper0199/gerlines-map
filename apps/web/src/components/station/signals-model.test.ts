import type { ForecastHour, SignalNotice } from "@gerlines/schema/signals";
import { describe, expect, it } from "vitest";
import {
  causeCounts,
  forecastSummary,
  lastDays,
  type PunctualityDay,
  punctualityDay,
  readingsOf,
  recordedAt,
  shareOfAll,
  trainsWithCause,
  warningLevel,
} from "./signals-model.ts";

const SCHEDULED = "2026-11-13T15:10:00.000Z";

function reported(number: string, causeCode: string | null, endedAt: string | null = null) {
  return {
    neutral: false,
    kind: "delay_cause",
    causeCode,
    endedAt,
    train: { category: "RE", number, line: "RE1" },
    scheduledAt: SCHEDULED,
  } as unknown as SignalNotice;
}

const neutral = {
  neutral: true,
  causeCode: "external.emergency",
  eva: 9999999,
  train: { category: "RE", number: "990009", line: "901" },
  scheduledAt: SCHEDULED,
  sourceId: "db-iris",
} as SignalNotice;

describe("reported causes", () => {
  it("counts each train once per cause and never the neutral class, a quality note or an ended notice", () => {
    const notices = [
      reported("1", "infrastructure.signal"),
      reported("1", "infrastructure.signal"),
      reported("2", "infrastructure.signal"),
      reported("2", "operational.crew"),
      reported("3", "quality.wifi"),
      reported("4", "strike", SCHEDULED),
      reported("5", null),
      neutral,
      neutral,
    ];
    expect(causeCounts(notices)).toEqual([
      { code: "infrastructure.signal", trains: 2 },
      { code: "operational.crew", trains: 1 },
    ]);
    expect(trainsWithCause(notices)).toBe(2);
    expect(causeCounts([neutral])).toEqual([]);
    expect(trainsWithCause([neutral])).toBe(0);
  });
});

describe("what a section may say", () => {
  it("tells a gap in the recording from a quiet day", () => {
    const coverage = {
      filledBy: "replay",
      live: false,
      covered: true,
      reason: null,
      from: "2026-11-12T19:00:00.000Z",
      to: "2026-11-19T17:00:00.000Z",
    } as const;
    expect(recordedAt(coverage, SCHEDULED)).toBe(true);
    expect(recordedAt(coverage, "2026-11-07T12:00:00.000Z")).toBe(false);
    expect(recordedAt({ ...coverage, from: null }, SCHEDULED)).toBe(false);
  });

  it("numbers a severity and leaves an unknown one without a number", () => {
    expect(warningLevel({ severity: "Severe" })).toBe(3);
    expect(warningLevel({ severity: "Unknown" })).toBeNull();
    expect(warningLevel({ severity: null })).toBeNull();
  });

  it("gives only plain measured values, gusts in km per hour", () => {
    const value = (parameter: string, status: string, number: number | null) => ({
      parameter,
      status,
      value: number,
    });
    const values = [
      value("temperature_c", "value", 4.2),
      value("gust_m_s", "value", 10),
      value("precipitation_mm", "missing", null),
      value("snow_depth_cm", "value", 0),
    ] as never;
    expect(readingsOf({ values })).toEqual([
      { parameter: "temperature_c", value: 4.2 },
      { parameter: "gust_m_s", value: 36 },
    ]);
  });

  it("sums the forecast up and keeps a missing gust missing", () => {
    const hour = (temperatureC: number | null, precipitationMm: number | null) =>
      ({ temperatureC, precipitationMm, gustMS: null }) as ForecastHour;
    expect(forecastSummary([hour(3, 0.4), hour(null, null), hour(7, 1)])).toEqual({
      low: 3,
      high: 7,
      rainMm: 1.4,
      gustKmh: null,
    });
    expect(forecastSummary([])).toBeNull();
  });
});

describe("punctuality by day and hour", () => {
  const byHour = [
    { hour: 7, stops: 40, cancelled: 0, observedArrivals: 30, punctual6: 0.5, meanDelayS: 1 },
    { hour: 8, stops: 40, cancelled: 0, observedArrivals: 10, punctual6: 0.9, meanDelayS: 1 },
    { hour: 9, stops: 40, cancelled: 0, observedArrivals: 0, punctual6: null, meanDelayS: null },
  ];
  const period = { from: "2026-11-12", to: "2026-11-12", days: 1 };
  const whole = {
    day: "2026-11-12",
    stops: 80,
    cancelled: 0,
    observedArrivals: 40,
    punctual6: 0.6,
    punctual16: 0.9,
    meanDelayS: 1,
  };
  const day = punctualityDay({ byDay: [whole], byHour, period }) as PunctualityDay;

  it("leaves out a day the recording holds only in part", () => {
    expect(punctualityDay({ byDay: [{ ...whole, partial: true }], byHour, period })).toBeNull();
  });

  it("keeps an hour without arrivals missing", () => {
    expect(day.hours).toHaveLength(24);
    expect(day.hours[7]).toEqual({ share: 0.5, arrivals: 30 });
    expect(day.hours[9]).toBeNull();
    expect(day.hours[0]).toBeNull();
  });

  it("weighs the hours by their arrivals", () => {
    expect(shareOfAll([day])).toBeCloseTo(0.6);
    expect(shareOfAll([])).toBeNull();
  });

  it("takes the seven days before the running one", () => {
    expect(lastDays("2026-11-13")).toEqual([
      "2026-11-06",
      "2026-11-07",
      "2026-11-08",
      "2026-11-09",
      "2026-11-10",
      "2026-11-11",
      "2026-11-12",
    ]);
  });
});
