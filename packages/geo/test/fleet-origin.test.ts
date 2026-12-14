import { describe, expect, it } from "vitest";
import { MotionFleet } from "../src/fleet.ts";
import { buildMotionPlan, type MotionPlan } from "../src/plan.ts";
import { createShape } from "../src/shape.ts";
import { FRANKFURT_MERCATOR } from "./arbitraries.ts";

const { x: X0, y: Y0 } = FRANKFURT_MERCATOR;
const LINE = createShape({ x: [X0, X0 + 150_000], y: [Y0, Y0], s: [0, 150_000] });
const DYNAMICS = { maxSpeed: 83, acceleration: 0.5, deceleration: 0.6 };
const DEPARTURE = 1800;
const FPS = 60;

function waitingAt(origin: number, departure = DEPARTURE): MotionPlan {
  return buildMotionPlan({
    stops: [
      { s: origin, departure },
      { s: 140_000, arrival: departure + 3600 },
    ],
    dynamics: DYNAMICS,
  });
}

interface Run {
  readonly fleet: MotionFleet;
  readonly slot: number;
  readonly visible: number[];
  now: number;
}

function standing(origin: number): Run {
  const fleet = new MotionFleet();
  const slot = fleet.add(LINE, waitingAt(origin), 0);
  const run: Run = { fleet, slot, visible: [], now: 0 };
  runFor(run, 30);
  return run;
}

function runFor(run: Run, seconds: number): void {
  const end = run.now + seconds;
  while (run.now < end) {
    run.now = Math.round((run.now + 1 / FPS) * FPS) / FPS;
    run.fleet.advance(run.now);
    if ((run.fleet.alpha[run.slot] as number) > 0)
      run.visible.push(run.fleet.s[run.slot] as number);
  }
}

describe("MotionFleet: a train that has not left its first stop", () => {
  it("appears at its new origin when the source moves it 6 km back and 62 km on", () => {
    const run = standing(10_000);
    expect(run.fleet.s[run.slot]).toBe(10_000);
    run.visible.length = 0;
    expect(run.fleet.update(run.slot, waitingAt(4_000), run.now).crossfade).toBe("start");
    runFor(run, 26);
    expect(run.fleet.s[run.slot]).toBe(4_000);
    expect(run.fleet.alpha[run.slot]).toBe(1);
    expect(run.fleet.update(run.slot, waitingAt(66_000), run.now).crossfade).toBe("start");
    runFor(run, 30);
    expect(run.fleet.s[run.slot]).toBe(66_000);
    expect(run.fleet.alpha[run.slot]).toBe(1);
    const between = run.visible.filter((s) => s !== 10_000 && s !== 4_000 && s !== 66_000);
    expect(between).toEqual([]);
  });

  it("does not slide to an origin moved less than the crossfade distance", () => {
    const run = standing(10_000);
    run.visible.length = 0;
    expect(run.fleet.update(run.slot, waitingAt(11_500), run.now).crossfade).toBe("start");
    runFor(run, 30);
    expect(run.fleet.s[run.slot]).toBe(11_500);
    expect(run.visible.filter((s) => s !== 10_000 && s !== 11_500)).toEqual([]);
  });

  it("moves a waiting train within 24 m without a fade and from 26 m on as a start", () => {
    for (const [moved, expected] of [
      [24, undefined],
      [26, "start"],
      [-24, undefined],
      [-26, "start"],
    ] as const) {
      const run = standing(10_000);
      expect(run.fleet.update(run.slot, waitingAt(10_000 + moved), run.now).crossfade).toBe(
        expected,
      );
    }
  });

  it("treats a train that has just left its origin as running, not as a start", () => {
    const waiting = standing(10_000);
    expect(waiting.fleet.update(waiting.slot, waitingAt(15_000), waiting.now).crossfade).toBe(
      "start",
    );
    const fleet = new MotionFleet();
    const slot = fleet.add(LINE, waitingAt(10_000, 10), 0);
    let now = 0;
    while ((fleet.s[slot] as number) <= 10_000) {
      now = Math.round((now + 1 / FPS) * FPS) / FPS;
      fleet.advance(now);
    }
    expect(fleet.v[slot]).toBeGreaterThan(0);
    expect(fleet.s[slot]).toBeLessThan(10_001);
    expect(fleet.update(slot, waitingAt(15_000, now + 600), now).crossfade).toBe("distance");
  });

  it("takes an origin moved again while the train fades out to the latest place", () => {
    const run = standing(10_000);
    run.visible.length = 0;
    expect(run.fleet.update(run.slot, waitingAt(4_000), run.now).crossfade).toBe("start");
    runFor(run, 0.1);
    expect(run.fleet.alpha[run.slot]).toBeGreaterThan(0);
    expect(run.fleet.alpha[run.slot]).toBeLessThan(1);
    expect(run.fleet.update(run.slot, waitingAt(66_000), run.now).crossfade).toBe("start");
    runFor(run, 5);
    expect(run.fleet.lastCrossfade(run.slot)).toBe("start");
    expect(run.fleet.swaps[run.slot]).toBe(1);
    expect(run.fleet.s[run.slot]).toBe(66_000);
    expect(run.fleet.alpha[run.slot]).toBe(1);
    expect(run.visible.filter((s) => s !== 10_000 && s !== 66_000)).toEqual([]);
  });

  it("keeps a waiting train in place when only its departure time changes", () => {
    const run = standing(10_000);
    expect(run.fleet.update(run.slot, waitingAt(10_000, DEPARTURE + 300), run.now).crossfade).toBe(
      undefined,
    );
    runFor(run, 5);
    expect(run.fleet.alpha[run.slot]).toBe(1);
    expect(run.fleet.s[run.slot]).toBe(10_000);
  });

  it("chases a train the source says has already left as a running train", () => {
    const run = standing(10_000);
    const left = waitingAt(10_000, run.now - 60);
    expect(run.fleet.update(run.slot, left, run.now).crossfade).toBe(undefined);
    const gone = waitingAt(30_000, run.now - 60);
    expect(run.fleet.update(run.slot, gone, run.now).crossfade).toBe("distance");
  });

  it("crossfades a running train the source moves forward by kilometres for distance", () => {
    const fleet = new MotionFleet();
    const slot = fleet.add(LINE, waitingAt(10_000, 0), 0);
    for (let n = 1; n <= 600 * FPS; n++) fleet.advance(n / FPS);
    expect(fleet.v[slot]).toBeGreaterThan(0);
    const ahead = buildMotionPlan({
      stops: [
        { s: 10_000, departure: -600 },
        { s: 140_000, arrival: 2400 },
      ],
      dynamics: DYNAMICS,
    });
    expect(fleet.update(slot, ahead, 600).crossfade).toBe("distance");
  });
});
