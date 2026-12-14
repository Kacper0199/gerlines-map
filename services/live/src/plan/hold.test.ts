import { createTargetState, evaluatePlan, type MotionPlan } from "@gerlines/geo";
import {
  dynamicsFor,
  type FrameCategory,
  type MotionStop,
  motionPlanOf,
} from "@gerlines/geo/client-plan";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { approachDistance, type HoldDecision, holdAtApproach } from "./hold.ts";

const T = 1_793_000_000;
const SHAPE = 200_000;

function plan(stops: readonly MotionStop[], category: FrameCategory = "reg"): MotionPlan {
  const built = motionPlanOf(stops, category, SHAPE);
  if (!built) throw new Error("plan needs two stops");
  return built;
}

function stop(s: number, arrival: number, departure = arrival): MotionStop {
  return { s, arrival, departure, cancelled: false };
}

function targetAt(motion: MotionPlan, t: number): { s: number; v: number } {
  const target = createTargetState();
  evaluatePlan(motion, t, target);
  return { s: target.s, v: target.v };
}

function held(decision: HoldDecision) {
  if (decision.kind !== "hold") throw new Error(`expected a hold, got ${decision.kind}`);
  return decision;
}

/** The time at which the plan's target reaches arc length s (the target never runs back). */
function timeAt(motion: MotionPlan, s: number, from: number, to: number): number {
  let low = from;
  let high = to;
  for (let i = 0; i < 60; i++) {
    const middle = (low + high) / 2;
    if (targetAt(motion, middle).s < s) low = middle;
    else high = middle;
  }
  return high;
}

/**
 * The lowest share of the published plan's speed at the same place that the plan with the hold
 * runs at, from the update until it brakes into the hold point. Where the hold point is too near
 * for the published speed, the share is of the highest speed a leg that short reaches at the
 * category's accelerations.
 */
function slowestShareOnTheWayIn(
  published: MotionPlan,
  next: MotionPlan,
  now: number,
  publishedArrival: number,
  category: FrameCategory,
): number {
  const legIn = next.legs[0];
  if (!legIn) throw new Error("the plan with the hold has no leg");
  const dynamics = dynamicsFor(category);
  const nominal = 1 / (2 * dynamics.acceleration) + 1 / (2 * dynamics.deceleration);
  const reachable = Math.sqrt((legIn.s1 - legIn.s0) / nominal);
  let share = Number.POSITIVE_INFINITY;
  const until = legIn.decelerationStart - 1e-6;
  for (let k = 0; k <= 200; k++) {
    const t = now + ((until - now) * k) / 200;
    if (!(t >= now)) break;
    const drawn = targetAt(next, t);
    const then = timeAt(published, drawn.s, now, publishedArrival);
    const before = Math.min(targetAt(published, then).v, reachable);
    if (before > 0.01) share = Math.min(share, drawn.v / before);
  }
  return share;
}

describe("approachDistance", () => {
  it("is 1,500 m for hsr, ld and night and 800 m otherwise", () => {
    expect(approachDistance("hsr")).toBe(1500);
    expect(approachDistance("night")).toBe(1500);
    expect(approachDistance("sbahn")).toBe(800);
    expect(approachDistance("unknown")).toBe(800);
  });
});

describe("holdAtApproach", () => {
  const published = [stop(1000, T - 60, T), stop(16_000, T + 600, T + 660), stop(40_000, T + 1500)];

  it("keeps the target where it is at t_u and holds before the station", () => {
    const motion = plan(published);
    const now = T + 300;
    const before = targetAt(motion, now);
    const decision = held(
      holdAtApproach({
        plan: motion,
        dynamics: dynamicsFor("reg"),
        approach: 800,
        now,
        fromS: 1000,
        fromDeparture: T,
        nextS: 16_000,
        newArrival: T + 600 + 240,
      }),
    );
    expect(decision.s).toBeGreaterThan(before.s);
    expect(decision.s).toBeLessThanOrEqual(16_000 - 50);
    expect(decision.s).toBeGreaterThanOrEqual(16_000 - 800);
    expect(Number.isInteger(decision.arrival) && Number.isInteger(decision.departure)).toBe(true);
    expect(decision.departure - decision.arrival).toBeGreaterThanOrEqual(10);
    const next = plan([
      stop(1000, T - 60, T),
      stop(decision.s, decision.arrival, decision.departure),
      stop(16_000, T + 840, T + 900),
      stop(40_000, T + 1740),
    ]);
    expect(Math.abs(targetAt(next, now).s - before.s)).toBeLessThan(0.01);
  });

  it("can repeat: a second delay is fitted against the plan with the hold point", () => {
    const first = plan(published);
    const firstNow = T + 300;
    const one = held(
      holdAtApproach({
        plan: first,
        dynamics: dynamicsFor("reg"),
        approach: 800,
        now: firstNow,
        fromS: 1000,
        fromDeparture: T,
        nextS: 16_000,
        newArrival: T + 840,
      }),
    );
    const second = plan([
      stop(1000, T - 60, T),
      stop(one.s, one.arrival, one.departure),
      stop(16_000, T + 840, T + 900),
    ]);
    const secondNow = firstNow + 60;
    const before = targetAt(second, secondNow);
    const decision = holdAtApproach({
      plan: second,
      dynamics: dynamicsFor("reg"),
      approach: 800,
      now: secondNow,
      fromS: 1000,
      fromDeparture: T,
      nextS: 16_000,
      newArrival: T + 840 + 180,
    });
    const two = held(decision);
    const third = plan([
      stop(1000, T - 60, T),
      stop(two.s, two.arrival, two.departure),
      stop(16_000, T + 1020, T + 1080),
    ]);
    expect(Math.abs(targetAt(third, secondNow).s - before.s)).toBeLessThan(0.01);
  });

  it("absorbs the delay as dwell when the train is already within its braking distance", () => {
    const motion = plan(published);
    expect(
      holdAtApproach({
        plan: motion,
        dynamics: dynamicsFor("reg"),
        approach: 800,
        now: T + 595,
        fromS: 1000,
        fromDeparture: T,
        nextS: 16_000,
        newArrival: T + 900,
      }),
    ).toEqual({ kind: "absorb" });
  });

  it("refits when the hold would be shorter than 10 s or the train has not left", () => {
    const motion = plan(published);
    const context = {
      plan: motion,
      dynamics: dynamicsFor("reg"),
      approach: 800,
      fromS: 1000,
      fromDeparture: T,
      nextS: 16_000,
    };
    expect(holdAtApproach({ ...context, now: T + 300, newArrival: T + 605 }).kind).toBe("refit");
    expect(holdAtApproach({ ...context, now: T, newArrival: T + 900 }).kind).toBe("refit");
  });

  it("keeps the target in place for any leg, position and delay (property)", () => {
    const kinds = { hold: 0, absorb: 0, refit: 0 };
    fc.assert(
      fc.property(
        fc.integer({ min: 2_000, max: 60_000 }),
        fc.double({ min: 0.35, max: 0.95, noNaN: true }),
        fc.double({ min: 0.05, max: 0.95, noNaN: true }),
        fc.integer({ min: 31, max: 1800 }),
        fc.constantFrom("hsr" as const, "reg" as const),
        (length, speedShare, progress, delay, category) => {
          const dynamics = dynamicsFor(category);
          const duration = Math.ceil(length / (dynamics.maxSpeed * speedShare)) + 60;
          const motion = plan(
            [stop(500, T - 60, T), stop(500 + length, T + duration, T + duration + 60)],
            category,
          );
          const now = T + Math.max(1, Math.floor(duration * progress));
          const before = targetAt(motion, now);
          const decision = holdAtApproach({
            plan: motion,
            dynamics,
            approach: approachDistance(category),
            now,
            fromS: 500,
            fromDeparture: T,
            nextS: 500 + length,
            newArrival: T + duration + delay,
          });
          kinds[decision.kind]++;
          if (decision.kind !== "hold") return true;
          const next = plan(
            [
              stop(500, T - 60, T),
              stop(decision.s, decision.arrival, decision.departure),
              stop(500 + length, T + duration + delay),
            ],
            category,
          );
          expect(Math.abs(targetAt(next, now).s - before.s)).toBeLessThan(0.01);
          expect(decision.arrival).toBeGreaterThan(now);
          expect(decision.departure - decision.arrival).toBeGreaterThanOrEqual(10);
          expect(decision.s).toBeGreaterThan(before.s);
          expect(decision.s).toBeLessThanOrEqual(500 + length - 50);
          expect(next.adjustments).toBe(0);
          return true;
        },
      ),
      { seed: 20261029, numRuns: 300 },
    );
    expect(kinds.hold).toBeGreaterThan(150);
  });

  describe("a train that is still accelerating (the hold rule never crawls)", () => {
    const FROM = 62_000;
    const STATION = 165_000;
    const PLANNED = 2300;
    const published = [
      stop(FROM, T - 120, T),
      stop(STATION, T + PLANNED, T + PLANNED + 120),
      stop(199_000, T + PLANNED + 1200),
    ];
    const dynamics = dynamicsFor("hsr");
    const now = T + 52;

    function decide(delay: number): HoldDecision {
      return holdAtApproach({
        plan: plan(published, "hsr"),
        dynamics,
        approach: approachDistance("hsr"),
        now,
        fromS: FROM,
        fromDeparture: T,
        nextS: STATION,
        newArrival: T + PLANNED + delay,
      });
    }

    it("starts from a train 52 s out of its stop at 26 m/s on a leg planned at 46 m/s", () => {
      const motion = plan(published, "hsr");
      expect(targetAt(motion, now).v).toBeCloseTo(26, 6);
      expect(motion.legs[0]?.cruiseSpeed).toBeCloseTo(46.5, 1);
    });

    it.each([60, 120, 300, 1800])(
      "holds within the approach of the station for +%i s, or not at all",
      (delay) => {
        const decision = decide(delay);
        if (decision.kind === "hold") {
          const braking = 26 ** 2 / (2 * dynamics.deceleration);
          expect(STATION - decision.s).toBeLessThanOrEqual(1500 + braking);
        }
        expect(decision.kind).toBe(delay >= 120 ? "hold" : "refit");
      },
    );

    it.each([300, 1800])(
      "runs to the hold point as fast as it was planned to for +%i s",
      (delay) => {
        const motion = plan(published, "hsr");
        const decision = held(decide(delay));
        const next = plan(
          [
            stop(FROM, T - 120, T),
            stop(decision.s, decision.arrival, decision.departure),
            stop(STATION, T + PLANNED + delay, T + PLANNED + delay + 120),
          ],
          "hsr",
        );
        const publishedCruise = motion.legs[0]?.cruiseSpeed ?? Number.NaN;
        expect(next.legs[0]?.cruiseSpeed).toBeGreaterThanOrEqual(publishedCruise * 0.999);
        expect(next.legs[0]?.cruiseSpeed).toBeLessThanOrEqual(publishedCruise * 1.001);
        expect(Math.abs(targetAt(next, now).s - targetAt(motion, now).s)).toBeLessThan(0.01);
        expect(
          slowestShareOnTheWayIn(motion, next, now, T + PLANNED, "hsr"),
        ).toBeGreaterThanOrEqual(0.9);
        expect(next.adjustments).toBe(0);
      },
    );
  });

  const CATEGORIES = ["hsr", "ld", "night", "rfast", "reg", "sbahn"] as const;
  type Kind = (typeof CATEGORIES)[number];
  const FROM_S = 500;
  /** A whole-second arrival moves the speed of a leg shorter than this (s) by more than a tenth. */
  const SHORT_WAY_IN_S = 20;

  /** One leg planned at a share of the top speed, a later arrival learnt at a share of its time. */
  function lateOnALeg(
    length: number,
    speedShare: number,
    progress: number,
    delay: number,
    kind: Kind,
  ) {
    const dynamics = dynamicsFor(kind);
    const duration = Math.ceil(length / (dynamics.maxSpeed * speedShare)) + 60;
    const station = FROM_S + length;
    const motion = plan(
      [stop(FROM_S, T - 60, T), stop(station, T + duration, T + duration + 60)],
      kind,
    );
    const now = T + Math.max(1, Math.floor(duration * progress));
    const decision = holdAtApproach({
      plan: motion,
      dynamics,
      approach: approachDistance(kind),
      now,
      fromS: FROM_S,
      fromDeparture: T,
      nextS: station,
      newArrival: T + duration + delay,
    });
    const withHold = (hold: { s: number; arrival: number; departure: number }) =>
      plan(
        [
          stop(FROM_S, T - 60, T),
          stop(hold.s, hold.arrival, hold.departure),
          stop(station, T + duration + delay),
        ],
        kind,
      );
    return { dynamics, duration, station, motion, now, decision, withHold };
  }

  it("never holds far from the station nor slows the way in, for any age of the leg (property, 2,000 cases)", () => {
    const seen = { hold: 0, absorb: 0, refit: 0, accelerating: 0, slack: 0, wayIn: 0 };
    fc.assert(
      fc.property(
        fc.integer({ min: 1_500, max: 120_000 }),
        fc.double({ min: 0.15, max: 0.98, noNaN: true }),
        fc.oneof(
          fc.double({ min: 0.001, max: 0.08, noNaN: true }),
          fc.double({ min: 0.001, max: 0.999, noNaN: true }),
        ),
        fc.integer({ min: 31, max: 3600 }),
        fc.constantFrom(...CATEGORIES),
        (length, speedShare, progress, delay, kind) => {
          const made = lateOnALeg(length, speedShare, progress, delay, kind);
          const { dynamics, duration, station, motion, now, decision } = made;
          seen[decision.kind]++;
          if (decision.kind !== "hold") return true;
          const leg = motion.legs[0] as MotionPlan["legs"][number];
          if (now < leg.accelerationEnd) seen.accelerating++;
          if (leg.cruiseSpeed < 0.6 * dynamics.maxSpeed) seen.slack++;
          const next = made.withHold(decision);
          const oneSecond = dynamics.maxSpeed;
          expect(station - decision.s).toBeLessThanOrEqual(
            approachDistance(kind) + oneSecond + 0.01,
          );
          expect(decision.s).toBeLessThanOrEqual(station - 50);
          expect(Math.abs(targetAt(next, now).s - targetAt(motion, now).s)).toBeLessThan(0.01);
          expect(decision.arrival).toBeGreaterThan(now);
          expect(decision.departure - decision.arrival).toBeGreaterThanOrEqual(10);
          expect(next.adjustments).toBe(0);
          if (decision.arrival - T < SHORT_WAY_IN_S) return true;
          seen.wayIn++;
          expect(
            slowestShareOnTheWayIn(motion, next, now, T + duration, kind),
          ).toBeGreaterThanOrEqual(0.9);
          return true;
        },
      ),
      { seed: 20261211, numRuns: 2000 },
    );
    expect(seen.hold).toBeGreaterThan(800);
    expect(seen.accelerating).toBeGreaterThan(100);
    expect(seen.slack).toBeGreaterThan(200);
    expect(seen.wayIn).toBeGreaterThan(0.9 * seen.hold);
  });
});
