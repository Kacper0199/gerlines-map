import { motionPlanOf } from "@gerlines/geo/client-plan";
import { decodeKeyframe, encodeKeyframe, frameToObject } from "@gerlines/live-frame";
import { describe, expect, it } from "vitest";
import { livePlanFromRecord } from "../engine/engine.ts";
import { stopsOf } from "../evidence/continuity.ts";
import type { StaticRun } from "../model.ts";
import type { ForecastRow, SourceView } from "../realtime/store.ts";
import {
  BACK_TOLERANCE_M,
  buildPlan,
  createPlanStats,
  KEPT_WHOLE_MAX_S,
  type LivePlan,
  motionOfPlan,
  type PlanOutcome,
  type PlanStats,
  targetOf,
  tripRecordOf,
} from "./trip-plan.ts";

const T = 1_793_000_000;
const PLACES = ["p0", "p1", "p2", "p3"];

const RUN: StaticRun = {
  instanceId: "00000000-0000-5000-8000-000000000001",
  serviceDate: "2026-10-25",
  feedVersionId: 1,
  tripKey: "t1",
  category: "reg",
  categoryCode: "reg",
  foreign: false,
  line: "RE 1",
  trainNumber: 4711,
  shortName: "4711",
  operatorId: null,
  patternId: "p",
  stopPlaces: PLACES,
  arrivals: Float64Array.from([T - 60, T + 600, T + 1500, T + 2400]),
  departures: Float64Array.from([T, T + 660, T + 1560, T + 2400]),
  passThrough: new Uint8Array(4),
  shape: {
    shapeNo: 17,
    hash: "ab".repeat(32),
    length: 60_000,
    stopArcs: Float64Array.from([1000, 21_000, 32_000, 50_000]),
    qaStatus: "pass",
  },
  gap: null,
};

function row(stopIndex: number, delay: number, extra: Partial<ForecastRow> = {}): ForecastRow {
  return {
    instanceId: RUN.instanceId,
    serviceDate: RUN.serviceDate,
    stopIndex,
    sourceId: "delfi-gtfs-rt",
    observedAt: T,
    predictedArrival: (RUN.arrivals[stopIndex] as number) + delay,
    predictedDeparture: (RUN.departures[stopIndex] as number) + delay,
    arrivalDelay: delay,
    departureDelay: delay,
    cancelled: false,
    explicit: true,
    stopPlaceId: PLACES[stopIndex] as string,
    ...extra,
  };
}

interface Setting {
  readonly run?: StaticRun;
  readonly stats?: PlanStats;
  readonly holdRule?: boolean;
  readonly keptWholeSince?: number | null;
}

function outcomeOf(
  now: number,
  published: LivePlan | null,
  rows: ForecastRow[] = [],
  setting: Setting = {},
): PlanOutcome {
  const run = setting.run ?? RUN;
  const source: SourceView | undefined = rows.length
    ? {
        sourceId: "delfi-gtfs-rt",
        firstSeen: T,
        lastSeen: T,
        stops: new Map(rows.map((r) => [r.stopIndex, r])),
      }
    : undefined;
  return buildPlan({
    run,
    source,
    now,
    published,
    publishedMotion: published ? motionOfPlan(published, run) : null,
    keptWholeSince: setting.keptWholeSince,
    holdRule: setting.holdRule ?? true,
    stats: setting.stats ?? createPlanStats(),
  });
}

function build(
  now: number,
  published: LivePlan | null,
  rows: ForecastRow[] = [],
  setting: Setting = {},
): LivePlan {
  const outcome = outcomeOf(now, published, rows, setting);
  if (outcome.kind !== "plan") throw new Error(`expected a plan, got ${outcome.kind}`);
  return outcome.plan;
}

function target(plan: LivePlan, t: number, run: StaticRun = RUN): number {
  const motion = motionOfPlan(plan, run);
  if (!motion) throw new Error("no motion");
  return targetOf(motion, t);
}

describe("the leg under the train", () => {
  it("keeps the target where it is when the next stop is cancelled mid-leg", () => {
    const first = build(T - 300, null);
    const now = T + 540;
    const second = build(now, first, [row(1, 0, { cancelled: true })]);
    expect(target(first, now)).toBeGreaterThan(19_000);
    expect(target(second, now)).toBeCloseTo(target(first, now), 6);
  });

  it("runs to the cancelled stop at its published arrival without dwelling, then on", () => {
    const first = build(T - 300, null);
    const second = build(T + 540, first, [row(1, 0, { cancelled: true })]);
    const kept = second.stops.find((stop) => stop.stopIndex === 1);
    expect(kept).toMatchObject({ cancelled: false, arrival: T + 600, departure: T + 600 });
    const third = build(T + 601, second, [row(1, 0, { cancelled: true })]);
    expect(third.stops[0]).toMatchObject({ stopIndex: 1, arrival: T + 600, departure: T + 600 });
    expect(target(third, T + 601)).toBeGreaterThanOrEqual(target(second, T + 601) - 1e-6);
    expect(target(third, T + 700)).toBeGreaterThan(21_000);
  });

  it("takes the delay from the next stop the train serves, not from the cancelled one", () => {
    const first = build(T - 300, null);
    const second = build(T + 540, first, [row(1, 900, { cancelled: true }), row(2, 120)]);
    expect(second.delay).toBe(120);
  });

  it("counts the cancelled stop it keeps as the end of the leg", () => {
    const first = build(T - 300, null);
    const stats = createPlanStats();
    build(T + 540, first, [row(1, 0, { cancelled: true })], { stats });
    expect(stats).toMatchObject({ legsKept: 1, keptCancelledEnds: 1, plansKept: 0 });
  });

  it("passes a stop cancelled just after the departure as reported, while that puts nothing back", () => {
    const first = build(T - 300, null);
    const now = T + 20;
    const stats = createPlanStats();
    const second = build(now, first, [row(1, 0, { cancelled: true })], { stats });
    expect(second.stops.find((stop) => stop.stopIndex === 1)?.cancelled).toBe(true);
    expect(target(second, now)).toBeGreaterThanOrEqual(target(first, now) - BACK_TOLERANCE_M);
    expect(stats).toMatchObject({ legsKept: 0, keptCancelledEnds: 0 });
  });

  it("runs to a destination cancelled mid-leg instead of leaving the map between stops", () => {
    const first = build(T - 300, null);
    const second = build(T + 700, first);
    const third = build(T + 1600, second);
    const now = T + 2000;
    const stats = createPlanStats();
    const fourth = build(now, third, [row(3, 0, { cancelled: true })], { stats });
    expect(fourth.stops.map((stop) => stop.stopIndex)).toEqual([2, 3]);
    expect(fourth.stops[1]).toMatchObject({ cancelled: false, arrival: T + 2400 });
    expect(target(fourth, now)).toBeCloseTo(target(third, now), 6);
    expect(stats).toMatchObject({ legsKept: 1, keptCancelledEnds: 1 });
    const after = outcomeOf(T + 2431, fourth, [row(3, 0, { cancelled: true })]);
    expect(after.kind).toBe("ended");
  });

  it("passes a stop cancelled before the train has left the stop behind", () => {
    const first = build(T - 300, null);
    const second = build(T - 30, first, [row(1, 0, { cancelled: true })]);
    expect(second.stops.find((stop) => stop.stopIndex === 1)?.cancelled).toBe(true);
  });
});

describe("a train under way is never put back", () => {
  it("keeps the leg when the next arrival moves 20 s later, and stands longer at the station", () => {
    const first = build(T - 300, null);
    const now = T + 540;
    const stats = createPlanStats();
    const second = build(now, first, [row(1, 20)], { stats });
    expect(target(second, now)).toBeCloseTo(target(first, now), 6);
    expect(second.stops[1]).toMatchObject({ stopIndex: 1, arrival: T + 600, departure: T + 680 });
    expect(second.delay).toBe(20);
    expect(stats).toMatchObject({ legsKept: 1, plansKept: 0, keptPastServed: 0 });
  });

  it("holds for every later arrival at every point of the leg, with and without the hold rule", () => {
    const first = build(T - 300, null);
    let worst = 0;
    for (const holdRule of [true, false]) {
      for (let now = T + 20; now < T + 600; now += 29) {
        for (let delay = 15; delay <= 600; delay += 5) {
          const second = build(now, first, [row(1, delay)], { holdRule });
          worst = Math.max(worst, target(first, now) - target(second, now));
        }
      }
    }
    expect(worst).toBeLessThanOrEqual(BACK_TOLERANCE_M);
  });

  it("takes an earlier arrival as reported: the train moves on, not back", () => {
    const first = build(T - 300, null);
    const now = T + 300;
    const stats = createPlanStats();
    const second = build(now, first, [row(1, -60)], { stats });
    expect(second.stops[1]?.arrival).toBe(T + 540);
    expect(target(second, now)).toBeGreaterThan(target(first, now));
    expect(stats.legsKept).toBe(0);
  });

  it("goes on from the report at the station the kept leg ends at", () => {
    const first = build(T - 300, null);
    const second = build(T + 540, first, [row(1, 20), row(2, 20), row(3, 20)]);
    const third = build(T + 690, second, [row(1, 20), row(2, 20), row(3, 20)]);
    expect(third.stops[0]).toMatchObject({ stopIndex: 1, arrival: T + 600, departure: T + 680 });
    expect(third.stops[1]).toMatchObject({ stopIndex: 2, arrival: T + 1520 });
  });

  it("passes a stop the report serves again when stopping there would put the train back", () => {
    const first = build(T - 300, null, [row(1, 0, { cancelled: true })]);
    const now = T + 560;
    const stats = createPlanStats();
    const second = build(now, first, [row(1, 388)], { stats });
    expect(target(second, now)).toBeGreaterThanOrEqual(target(first, now) - BACK_TOLERANCE_M);
    expect(second.stops.find((stop) => stop.stopIndex === 1)?.cancelled).toBe(true);
    expect(second.stops.find((stop) => stop.stopIndex === 2)).toMatchObject({
      arrival: T + 1500,
      departure: T + 1948,
    });
    expect(stats).toMatchObject({ legsKept: 1, keptPastServed: 1 });
  });
});

describe("stop arcs that fall", () => {
  const FALLING: StaticRun = {
    ...RUN,
    shape: {
      shapeNo: 18,
      hash: "cd".repeat(32),
      length: 60_000,
      stopArcs: Float64Array.from([1000, 21_000, 20_900, 50_000]),
      qaStatus: "pass",
    },
  };
  const setting = { run: FALLING };

  it("keeps the stop behind in the plan while its arc lies ahead of the stop the train left", () => {
    const first = build(T - 300, null, [], setting);
    const second = build(T + 700, first, [], setting);
    const now = T + 1570;
    const stats = createPlanStats();
    const third = build(now, second, [], { ...setting, stats });
    expect(third.stops.map((stop) => stop.stopIndex)).toEqual([1, 2, 3]);
    expect(target(second, now, FALLING)).toBeGreaterThan(21_000);
    expect(target(third, now, FALLING)).toBeCloseTo(target(second, now, FALLING), 6);
    expect(stats).toMatchObject({ legsKept: 0, plansKept: 0 });
  });

  it("goes through a frame and back with a hold point on that leg: no arc falls, every station is found again", () => {
    const first = build(T - 300, null, [], setting);
    const second = build(T + 700, first, [], setting);
    const third = build(T + 1570, second, [], setting);
    const held = build(T + 1700, third, [row(3, 900)], setting);
    expect(held.stops.map((stop) => stop.stopIndex)).toEqual([1, 2, -1, 3]);
    const record = tripRecordOf(7, FALLING, held);
    expect(record.stops.map((stop) => stop.s).slice(0, 2)).toEqual([21_000, 21_000]);
    const frame = encodeKeyframe({
      kind: "keyframe",
      sequence: 1,
      timetableVersion: 1,
      shapeEpoch: 1,
      timeBase: T + 1700,
      trips: [record],
    });
    const read = frameToObject(decodeKeyframe(frame)).trips[0];
    if (!read) throw new Error("no trip in the frame");
    const restored = livePlanFromRecord(read, FALLING);
    expect(restored?.stops.map((stop) => [stop.stopIndex, stop.s])).toEqual(
      held.stops.map((stop) => [stop.stopIndex, stop.s]),
    );
    const drawn = motionPlanOf(stopsOf(read, FALLING.shape?.stopArcs ?? []), "reg", 60_000);
    if (!drawn) throw new Error("no motion");
    expect(targetOf(drawn, T + 1700)).toBeCloseTo(target(held, T + 1700, FALLING), 2);
  });

  it("still takes a report for the stops ahead on that leg", () => {
    const first = build(T - 300, null, [], setting);
    const second = build(T + 700, first, [], setting);
    const third = build(T + 1570, second, [row(3, -120)], setting);
    expect(third.stops.at(-1)).toMatchObject({ stopIndex: 3, arrival: T + 2280 });
  });
});

describe("a published plan that no plan from the report can follow", () => {
  const AHEAD = 5000;
  const shifted = (plan: LivePlan): LivePlan => ({
    ...plan,
    stops: plan.stops.map((stop) => ({ ...stop, s: stop.s + AHEAD })),
  });
  const now = T + 300;

  it("stays whole at first: the report and the kept leg both lie behind it", () => {
    const published = shifted(build(T - 300, null));
    const stats = createPlanStats();
    const outcome = outcomeOf(now, published, [row(1, 20)], { stats });
    expect(outcome).toMatchObject({ kind: "plan", keptWhole: true });
    expect(outcome.kind === "plan" && outcome.plan).toBe(published);
    expect(stats).toMatchObject({ plansKept: 1, legsKept: 0, keepsGivenUp: 0 });
  });

  it("is still kept one second before the bound", () => {
    const published = shifted(build(T - 300, null));
    const keptWholeSince = now - KEPT_WHOLE_MAX_S + 1;
    const outcome = outcomeOf(now, published, [row(1, 20)], { keptWholeSince });
    expect(outcome).toMatchObject({ kind: "plan", keptWhole: true });
  });

  it("gives way to the report after 60 s, though that puts the train back", () => {
    const published = shifted(build(T - 300, null));
    const stats = createPlanStats();
    const keptWholeSince = now - KEPT_WHOLE_MAX_S;
    const outcome = outcomeOf(now, published, [row(1, 20)], { stats, keptWholeSince });
    if (outcome.kind !== "plan") throw new Error(`expected a plan, got ${outcome.kind}`);
    expect(outcome.keptWhole).toBeUndefined();
    expect(outcome.plan.stops[1]).toMatchObject({ stopIndex: 1, s: 21_000, arrival: T + 620 });
    expect(target(outcome.plan, now)).toBeLessThan(target(published, now) - 1000);
    expect(stats).toMatchObject({ plansKept: 0, keepsGivenUp: 1 });
  });
});
