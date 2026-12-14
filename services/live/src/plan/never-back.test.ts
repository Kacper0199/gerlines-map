import { describe, expect, it } from "vitest";
import { type FuzzTally, fuzzPlans } from "./motion-fuzz.test-support.ts";

const FIXED_SEED = 1;
const TRIALS = 400;
const DAY_MS = 86_400_000;
/** A new seed every UTC day, or the one named in GERLINES_FUZZ_SEED to run a failure again. */
const ROTATING_SEED = Number(process.env.GERLINES_FUZZ_SEED ?? Math.floor(Date.now() / DAY_MS));
const DISPLAY_STEP_S = 0.25;

function expectNeverBack(tally: FuzzTally): void {
  const again = `run it again with GERLINES_FUZZ_SEED=${tally.seed}`;
  expect(tally.firstBackward, again).toBeNull();
  expect(tally.backward, again).toBe(0);
  expect(tally.firstUnfinished, again).toBeNull();
  expect(tally.recordsRefused, `plans no frame can carry, ${again}`).toBe(0);
  expect(tally.restartsLost, `restarts that lost the plan, ${again}`).toBe(0);
  expect(tally.maxClientPlanGap, `metres between engine and client target, ${again}`).toBeLessThan(
    0.05,
  );
  expect(tally.stats.plansKept + tally.stats.keepsGivenUp, `whole plans kept, ${again}`).toBe(0);
}

function expectPlansATrainCanKeep(tally: FuzzTally): void {
  const again = `run it again with GERLINES_FUZZ_SEED=${tally.seed}`;
  expect(tally.overspeedLegs, `legs above top speed, ${again}`).toBe(0);
  expect(tally.overAccelerationLegs, `legs above 1.0 m/s2, ${again}`).toBe(0);
  expect(tally.plansTheClientRetimes, `plans the client retimes, ${again}`).toBe(0);
}

function expectSmoothDisplay(tally: FuzzTally): void {
  const again = `run it again with GERLINES_FUZZ_SEED=${tally.seed}`;
  expect(tally.displayBackward, `backward steps, ${again}`).toBe(0);
  expect(tally.jumps, `jumps, ${again}`).toBe(0);
  expect(tally.stalls, `stalls, ${again}`).toBe(0);
  expect(tally.visibleSwaps, `visible swaps, ${again}`).toBe(0);
  expect(tally.offTrack, `steps off the track, ${again}`).toBe(0);
  expect(tally.stepsAboveTheFleetBound, `steps above the fleet's bound, ${again}`).toBe(0);
  expect(tally.maxDisplaySpeedRatio, `drawn speed over top speed, ${again}`).toBeLessThanOrEqual(
    1.25 + 1e-9,
  );
  expect(tally.longestLagSeconds, `seconds over 1 km behind, ${again}`).toBeLessThanOrEqual(
    60 + DISPLAY_STEP_S,
  );
}

describe("random trips under random reports (seed 1, 400 trips)", () => {
  const tally = fuzzPlans(FIXED_SEED, TRIALS);

  it("covers plans, source switches, silent sources and restarts", () => {
    expect(tally.plans).toBeGreaterThan(20_000);
    expect(tally.sourceSwitches).toBeGreaterThan(500);
    expect(tally.sourceSilences).toBeGreaterThan(100);
    expect(tally.restarts).toBeGreaterThan(100);
    expect(tally.stats.legsKept).toBeGreaterThan(1000);
    expect(tally.swaps.lag).toBeGreaterThan(0);
  });

  it("never puts the target of a train under way back by more than 1 m, and ends every trip", () => {
    expectNeverBack(tally);
  });

  it("publishes no leg above the category's top speed or its acceleration ceiling, and times the client draws as they are", () => {
    expectPlansATrainCanKeep(tally);
  });

  it("draws no train backwards, off the track, above 1.25 times its top speed or over 1 km behind for more than 60 s", () => {
    expectSmoothDisplay(tally);
    expect(tally.maxDisplaySpeedRatio).toBeGreaterThan(1.1);
  });
});

describe("half of the same trips without the hold rule", () => {
  const tally = fuzzPlans(FIXED_SEED, TRIALS / 2, { holdRule: false });

  it("never puts a train under way back either: every later arrival becomes a longer stand", () => {
    expectNeverBack(tally);
    expect(tally.stats.holds.hold).toBe(0);
    expect(tally.stats.legsKept).toBeGreaterThan(1000);
  });

  it("keeps the legs and the display within their bounds", () => {
    expectPlansATrainCanKeep(tally);
    expectSmoothDisplay(tally);
  });
});

describe(`random trips of the day (seed ${ROTATING_SEED}, 400 trips)`, () => {
  const tally = fuzzPlans(ROTATING_SEED, TRIALS);

  it("holds the same rules for a seed no one has looked at", () => {
    expectNeverBack(tally);
    expectPlansATrainCanKeep(tally);
    expectSmoothDisplay(tally);
  });
});
