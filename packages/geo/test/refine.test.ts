import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ContinuityMeter, DEFAULT_CONTINUITY } from "../src/continuity.ts";
import { MotionFleet } from "../src/fleet.ts";
import { groundDistance } from "../src/mercator.ts";
import { buildMotionPlan, type MotionPlan } from "../src/plan.ts";
import {
  createShape,
  createShapeSample,
  type Shape,
  sampleShape,
  trackDirection,
} from "../src/shape.ts";
import { FRANKFURT_MERCATOR, PROPERTY_SEED, propertyRuns } from "./arbitraries.ts";

const { x: X0, y: Y0 } = FRANKFURT_MERCATOR;
const DYNAMICS = { maxSpeed: 44, acceleration: 0.7, deceleration: 0.8 };
const MERCATOR_PER_GROUND = 1 / groundDistance(X0, Y0, X0 + 1, Y0);

/** A curve of radius `radius` with a vertex every `spacing` metres of arc, and the same track from every `every`th vertex. */
function curve(radius: number, spacing: number, every: number): { full: Shape; lite: Shape } {
  const sweep = 2.2;
  const steps = Math.ceil((radius * sweep) / spacing / every) * every;
  const x: number[] = [];
  const y: number[] = [];
  const z: number[] = [];
  const s: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const angle = (sweep * i) / steps;
    x.push(X0 + radius * Math.sin(angle) * MERCATOR_PER_GROUND);
    y.push(Y0 + radius * (1 - Math.cos(angle)) * MERCATOR_PER_GROUND);
    z.push(100 + 3 * Math.sin(i / 7));
    s.push(
      i === 0
        ? 0
        : (s[i - 1] as number) +
            groundDistance(x[i - 1] as number, y[i - 1] as number, x[i] as number, y[i] as number),
    );
  }
  const kept = Array.from({ length: steps / every + 1 }, (_, k) => k * every);
  const pick = (values: number[]) => kept.map((i) => values[i] as number);
  return {
    full: createShape({ x, y, z, s }),
    lite: createShape({ x: pick(x), y: pick(y), z: pick(z), s: pick(s) }),
  };
}

/** A track that turns by `turn` radians to alternating sides after every `leg` metres, and the same track from every `every`th vertex. */
function zigzag(
  leg: number,
  turn: number,
  legs: number,
  every: number,
): { full: Shape; lite: Shape } {
  const x = [X0];
  const y = [Y0];
  const s = [0];
  for (let i = 1; i <= legs; i++) {
    const heading = i % 2 === 0 ? turn / 2 : -turn / 2;
    x.push((x[i - 1] as number) + leg * Math.cos(heading) * MERCATOR_PER_GROUND);
    y.push((y[i - 1] as number) + leg * Math.sin(heading) * MERCATOR_PER_GROUND);
    s.push(
      (s[i - 1] as number) +
        groundDistance(x[i - 1] as number, y[i - 1] as number, x[i] as number, y[i] as number),
    );
  }
  const kept = Array.from({ length: legs / every + 1 }, (_, k) => k * every);
  const pick = (values: number[]) => kept.map((i) => values[i] as number);
  return {
    full: createShape({ x, y, s }),
    lite: createShape({ x: pick(x), y: pick(y), s: pick(s) }),
  };
}

function planOn(shape: Shape, start: number): MotionPlan {
  return buildMotionPlan({
    stops: [
      { s: 0, departure: start },
      { s: shape.length * 0.45, arrival: start + 60, departure: start + 80 },
      { s: shape.length, arrival: start + 150 },
    ],
    dynamics: DYNAMICS,
    shapeLength: shape.length,
  });
}

const CURVE = curve(300, 10, 12);

function drawnDistance(fleet: MotionFleet, slot: number, shape: Shape): number {
  const sample = createShapeSample();
  sampleShape(shape, fleet.s[slot] as number, sample);
  return groundDistance(fleet.x[slot] as number, fleet.y[slot] as number, sample.x, sample.y);
}

/** Feeds the meter one frame of a slot with the direction of the track it is on, not its drawn heading. */
function observe(meter: ContinuityMeter, fleet: MotionFleet, slot: number, now: number): void {
  const direction = { x: 0, y: 0 };
  trackDirection(fleet.shapeOf(slot), fleet.s[slot] as number, direction);
  meter.observe(
    now,
    fleet.x[slot] as number,
    fleet.y[slot] as number,
    fleet.alpha[slot] as number,
    fleet.s[slot],
    false,
    fleet.settling(slot),
    direction.x,
    direction.y,
  );
}

/** How far the drawn point lies ahead of its place on the shape, along the track there (ground metres). */
function drawnAhead(fleet: MotionFleet, slot: number, shape: Shape): number {
  const sample = createShapeSample();
  sampleShape(shape, fleet.s[slot] as number, sample);
  const dx = (fleet.x[slot] as number) - sample.x;
  const dy = (fleet.y[slot] as number) - sample.y;
  return (dx * sample.tangentX + dy * sample.tangentY) / MERCATOR_PER_GROUND;
}

/** A train that waits `rest` seconds at the share `at` of the track and then runs to its end. */
function waitingAt(shape: Shape, at: number, rest: number): MotionPlan {
  return buildMotionPlan({
    stops: [
      { s: shape.length * at, departure: rest },
      { s: shape.length, arrival: rest + 200 },
    ],
    dynamics: DYNAMICS,
    shapeLength: shape.length,
  });
}

describe("MotionFleet.refine", () => {
  it("keeps the train where it is drawn and along the track, then glides onto the new shape", () => {
    const fleet = new MotionFleet();
    const twin = new MotionFleet();
    const slot = fleet.add(CURVE.lite, planOn(CURVE.lite, 0), 0);
    const other = twin.add(CURVE.lite, planOn(CURVE.lite, 0), 0);
    let now = 0;
    for (; now < 25; now += 1 / 60) {
      fleet.advance(now);
      twin.advance(now);
    }
    const before = [fleet.x[slot], fleet.y[slot], fleet.z[slot], fleet.s[slot], fleet.v[slot]];
    const offset = drawnDistance(fleet, slot, CURVE.full);
    expect(offset).toBeGreaterThan(0.5);
    expect(fleet.refine(slot, CURVE.full)).toBe("glide");
    expect(fleet.shapeOf(slot)).toBe(CURVE.full);
    expect(fleet.settling(slot)).toBe(true);
    expect(fleet.glideDistance(slot)).toBeCloseTo(offset, 6);
    expect(fleet.s[slot]).toBe(before[3]);
    expect(fleet.v[slot]).toBe(before[4]);
    expect(fleet.x[slot]).toBeCloseTo(before[0] as number, 6);
    expect(fleet.y[slot]).toBeCloseTo(before[1] as number, 6);
    expect(fleet.z[slot]).toBeCloseTo(before[2] as number, 6);
    const expected = Math.max(0.25, Math.sqrt((6 * offset) / 12));
    let settledAt = Number.NaN;
    let away = offset;
    for (let n = 0; n < 60 * 6; n++) {
      now += 1 / 60;
      fleet.advance(now);
      twin.advance(now);
      expect(fleet.s[slot]).toBe(twin.s[other]);
      expect(fleet.v[slot]).toBe(twin.v[other]);
      expect(fleet.alpha[slot]).toBe(twin.alpha[other]);
      const distance = drawnDistance(fleet, slot, CURVE.full);
      expect(distance).toBeLessThanOrEqual(away + 1e-9);
      away = distance;
      if (Number.isNaN(settledAt) && !fleet.settling(slot)) settledAt = (n + 1) / 60;
    }
    expect(settledAt).toBeGreaterThan(expected - 0.05);
    expect(settledAt).toBeLessThan(expected + 0.05);
    expect(drawnDistance(fleet, slot, CURVE.full)).toBe(0);
    expect(fleet.glideDistance(slot)).toBe(0);
    expect(fleet.swaps[slot]).toBe(0);
  });

  it("is a no-op for the shape the slot has and refuses another track or a free slot", () => {
    const fleet = new MotionFleet();
    const slot = fleet.add(CURVE.lite, planOn(CURVE.lite, 0), 0);
    fleet.advance(10);
    expect(fleet.refine(slot, CURVE.lite)).toBe("same");
    expect(fleet.settling(slot)).toBe(false);
    const longer = curve(300, 10, 6).full;
    const other = createShape({ x: [X0, X0 + 900], y: [Y0, Y0], s: [0, longer.length + 1] });
    expect(() => fleet.refine(slot, other)).toThrow(RangeError);
    expect(fleet.shapeOf(slot)).toBe(CURVE.lite);
    fleet.remove(slot);
    expect(() => fleet.refine(slot, CURVE.full)).toThrow(RangeError);
    expect(fleet.settling(slot)).toBe(false);
  });

  const PLACES = [0.31, 0.33, 0.36, 0.52, 0.55, 0.71];

  it("is tried where the simplified shape draws a standing train ahead of its place and where behind", () => {
    const ahead = PLACES.map((at) => {
      const fleet = new MotionFleet();
      const slot = fleet.add(CURVE.lite, waitingAt(CURVE.lite, at, 20), 0);
      fleet.advance(1);
      return drawnAhead(fleet, slot, CURVE.full);
    });
    expect(ahead.filter((metres) => metres > 0.01).length).toBeGreaterThan(0);
    expect(ahead.filter((metres) => metres < -0.01).length).toBeGreaterThan(0);
  });

  it.each(PLACES)(
    "draws a standing train where it stood until it runs on, and never back along its track (at %f of the track)",
    (at) => {
      const fleet = new MotionFleet();
      const slot = fleet.add(CURVE.lite, waitingAt(CURVE.lite, at, 20), 0);
      for (let now = 0; now < 5; now += 1 / 60) fleet.advance(now);
      const stood = [fleet.x[slot], fleet.y[slot]];
      const offset = drawnDistance(fleet, slot, CURVE.full);
      expect(offset).toBeGreaterThan(0.01);
      expect(fleet.refine(slot, CURVE.full)).toBe("glide");
      const meter = new ContinuityMeter();
      for (let now = 5; now < 19; now += 1 / 60) {
        fleet.advance(now);
        observe(meter, fleet, slot, now);
        expect([fleet.x[slot], fleet.y[slot]]).toEqual(stood);
      }
      expect(fleet.v[slot]).toBe(0);
      expect(fleet.settling(slot)).toBe(false);
      expect(fleet.glideDistance(slot)).toBeCloseTo(offset, 9);
      let away = offset;
      for (let now = 19; now < 60; now += 1 / 60) {
        const before = fleet.s[slot] as number;
        fleet.advance(now);
        observe(meter, fleet, slot, now);
        const distance = fleet.glideDistance(slot);
        expect(away - distance).toBeLessThanOrEqual(
          ((fleet.s[slot] as number) - before) / 3 + 1e-9,
        );
        away = distance;
      }
      expect(drawnDistance(fleet, slot, CURVE.full)).toBe(0);
      expect(fleet.glideDistance(slot)).toBe(0);
      expect(meter.report()).toMatchObject({
        jumps: 0,
        stalls: 0,
        backwardSteps: 0,
        drawnBackSteps: 0,
      });
    },
  );

  it("swaps while hidden when the two shapes draw the train further apart than the glide may show", () => {
    const fleet = new MotionFleet();
    const slot = fleet.add(CURVE.lite, planOn(CURVE.lite, 0), 0);
    let now = 0;
    for (; now < 25; now += 1 / 60) fleet.advance(now);
    const offset = drawnDistance(fleet, slot, CURVE.full);
    expect(offset).toBeGreaterThan(0.5);
    expect(fleet.refine(slot, CURVE.full, offset / 2)).toBe("hidden");
    expect(fleet.shapeOf(slot)).toBe(CURVE.lite);
    expect(fleet.glideDistance(slot)).toBe(0);
    const meter = new ContinuityMeter();
    let hidden = 0;
    for (let n = 0; n < 60; n++) {
      now += 1 / 60;
      fleet.advance(now);
      observe(meter, fleet, slot, now);
      if (fleet.alpha[slot] === 0) hidden++;
      const on = fleet.shapeOf(slot);
      if ((fleet.alpha[slot] as number) > 0) expect(drawnDistance(fleet, slot, on)).toBe(0);
    }
    expect(hidden).toBeGreaterThan(0);
    expect(fleet.shapeOf(slot)).toBe(CURVE.full);
    expect(fleet.alpha[slot]).toBe(1);
    expect(fleet.swaps[slot]).toBe(1);
    expect(fleet.lastCrossfade(slot)).toBe("shape");
    expect(meter.report()).toMatchObject({
      jumps: 0,
      backwardSteps: 0,
      drawnBackSteps: 0,
      visibleSwaps: 0,
      offTrackFrames: 0,
    });
    const wide = new MotionFleet();
    const other = wide.add(CURVE.lite, planOn(CURVE.lite, 0), 0);
    for (let t = 0; t < 25; t += 1 / 60) wide.advance(t);
    expect(wide.refine(other, CURVE.full, offset * 2)).toBe("glide");
  });

  it("ends a glide by a hidden swap when the view has come too close for it", () => {
    const fleet = new MotionFleet();
    const slot = fleet.add(CURVE.lite, planOn(CURVE.lite, 0), 0);
    let now = 0;
    for (; now < 25; now += 1 / 60) fleet.advance(now);
    fleet.refine(slot, CURVE.full);
    now += 1 / 60;
    fleet.advance(now);
    expect(fleet.glideDistance(slot)).toBeGreaterThan(0.1);
    fleet.hideGlide(slot);
    fleet.hideGlide(slot);
    const meter = new ContinuityMeter();
    for (let n = 0; n < 60; n++) {
      now += 1 / 60;
      fleet.advance(now);
      observe(meter, fleet, slot, now);
    }
    expect(fleet.glideDistance(slot)).toBe(0);
    expect(fleet.swaps[slot]).toBe(1);
    expect(fleet.alpha[slot]).toBe(1);
    expect(drawnDistance(fleet, slot, CURVE.full)).toBe(0);
    expect(meter.report()).toMatchObject({ jumps: 0, drawnBackSteps: 0, visibleSwaps: 0 });
    const resting = new MotionFleet();
    const other = resting.add(CURVE.full, planOn(CURVE.full, 0), 0);
    resting.hideGlide(other);
    resting.advance(1);
    expect(resting.swaps[other]).toBe(0);
  });

  it("gives a train that fades out for a new plan the refined shape when it comes back", () => {
    const shape = createShape({
      x: [X0, X0 + 9_000 * MERCATOR_PER_GROUND],
      y: [Y0, Y0],
      s: [0, 9_000],
    });
    const twoStops = (length: number, start: number) =>
      buildMotionPlan({
        stops: [
          { s: 0, departure: start },
          { s: length, arrival: start + 400 },
        ],
        dynamics: DYNAMICS,
        shapeLength: length,
      });
    const long = new MotionFleet();
    const fine = createShape({
      x: [X0, X0 + 4_000 * MERCATOR_PER_GROUND, X0 + 9_000 * MERCATOR_PER_GROUND],
      y: [Y0, Y0 + 3, Y0],
      s: [0, 4_000, 9_000],
    });
    const train = long.add(shape, twoStops(9_000, 0), 0);
    for (let now = 0; now < 100; now += 1 / 60) long.advance(now);
    expect(long.update(train, twoStops(9_000, -250), 100).crossfade).toBe("distance");
    expect(long.refine(train, fine)).toBe("hidden");
    expect(long.shapeOf(train)).toBe(shape);
    for (let now = 100; now < 102; now += 1 / 60) long.advance(now);
    expect(long.shapeOf(train)).toBe(fine);
    expect(long.swaps[train]).toBe(1);
    expect(long.settling(train)).toBe(false);
    expect(drawnDistance(long, train, fine)).toBe(0);
  });

  it("refines the shape a train is fading out towards, not the one it leaves", () => {
    const fleet = new MotionFleet();
    const slot = fleet.add(CURVE.lite, planOn(CURVE.lite, 0), 0);
    for (let now = 0; now < 20; now += 1 / 60) fleet.advance(now);
    const next = curve(180, 8, 9);
    expect(fleet.update(slot, planOn(next.lite, 0), 20, next.lite).crossfade).toBe("shape");
    expect(() => fleet.refine(slot, CURVE.full)).toThrow(RangeError);
    expect(fleet.refine(slot, next.full)).toBe("hidden");
    expect(fleet.shapeOf(slot)).toBe(CURVE.lite);
    expect(fleet.settling(slot)).toBe(false);
    for (let now = 20; now < 21; now += 1 / 60) fleet.advance(now);
    expect(fleet.shapeOf(slot)).toBe(next.full);
    expect(fleet.settling(slot)).toBe(false);
    expect(drawnDistance(fleet, slot, next.full)).toBe(0);
  });

  it("puts a hidden train on the new shape at once and ends a glide when the clock stands", () => {
    const fleet = new MotionFleet();
    const slot = fleet.add(CURVE.lite, planOn(CURVE.lite, 0), 0);
    for (let now = 0; now < 30; now += 1 / 60) fleet.advance(now);
    fleet.refine(slot, CURVE.full);
    expect(fleet.settling(slot)).toBe(true);
    fleet.settleFades(30);
    expect(fleet.settling(slot)).toBe(false);
    expect(drawnDistance(fleet, slot, CURVE.full)).toBe(0);
    const hidden = new MotionFleet();
    const broken = { ...planOn(CURVE.lite, 0), legData: new Float64Array(20).fill(Number.NaN) };
    const lost = hidden.add(CURVE.lite, broken as MotionPlan, 0);
    expect(hidden.refine(lost, CURVE.full)).toBe("swapped");
    expect(hidden.settling(lost)).toBe(false);
    expect(hidden.shapeOf(lost)).toBe(CURVE.full);
  });

  it("takes as long on the wall clock at ten times the replay speed", () => {
    const fleet = new MotionFleet();
    fleet.timeScale = 10;
    const slot = fleet.add(CURVE.lite, planOn(CURVE.lite, 0), 0);
    let now = 0;
    for (; now < 25; now += 10 / 60) fleet.advance(now);
    const offset = drawnDistance(fleet, slot, CURVE.full);
    const expected = Math.max(0.25, Math.sqrt((6 * offset) / 12));
    fleet.refine(slot, CURVE.full);
    let frames = 0;
    while (fleet.settling(slot)) {
      now += 10 / 60;
      fleet.advance(now);
      frames++;
    }
    expect(frames / 60).toBeGreaterThan(expected - 0.05);
    expect(frames / 60).toBeLessThan(expected + 0.05);
  });

  it("never reads as a jump, a stall or a step back, along the track or of the drawn point, whenever the shapes change and at any frame rate", {
    timeout: 120_000,
  }, () => {
    const shapes = [
      curve(300, 10, 12),
      curve(180, 8, 9),
      curve(900, 25, 14),
      zigzag(9, 1.9, 120, 3),
      zigzag(25, 1.2, 60, 5),
    ];
    const apart = shapes.map(({ full, lite }) => {
      const a = createShapeSample();
      const b = createShapeSample();
      let worst = 0;
      for (let s = 0; s <= full.length; s += 0.5) {
        sampleShape(full, s, a);
        sampleShape(lite, s, b);
        worst = Math.max(worst, groundDistance(a.x, a.y, b.x, b.y));
      }
      return worst;
    });
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: shapes.length - 1 }),
        fc.array(fc.double({ min: 0, max: 170, noNaN: true }), { minLength: 1, maxLength: 5 }),
        fc.constantFrom(1 / 120, 1 / 60, 1 / 30, 1 / 24),
        fc.double({ min: 0, max: 0.3, noNaN: true }),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.constantFrom(Number.POSITIVE_INFINITY, 2, 0.3),
        (which, swaps, frame, jitter, seed, maxGlide) => {
          const { full, lite } = shapes[which] as (typeof shapes)[0];
          const fleet = new MotionFleet();
          const slot = fleet.add(lite, planOn(lite, 2), 0);
          const meter = new ContinuityMeter(DEFAULT_CONTINUITY);
          const due = [...swaps].sort((a, b) => a - b);
          let state = seed;
          const random = () => {
            state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
            return state / 0x100000000;
          };
          let current = lite;
          let furthest = 0;
          for (let now = 0; now < 175; now += frame * (1 + jitter * (2 * random() - 1))) {
            while (due.length > 0 && (due[0] as number) <= now) {
              due.shift();
              current = current === lite ? full : lite;
              fleet.refine(slot, current, maxGlide);
            }
            fleet.advance(now);
            observe(meter, fleet, slot, now);
            furthest = Math.max(furthest, drawnDistance(fleet, slot, full));
            expect(fleet.glideDistance(slot)).toBeLessThanOrEqual(
              Math.min(maxGlide, 2 * (apart[which] as number)) + 1e-6,
            );
          }
          const report = meter.report();
          expect(report.jumps).toBe(0);
          expect(report.stalls).toBe(0);
          expect(report.backwardSteps).toBe(0);
          expect(report.drawnBackSteps).toBe(0);
          expect(report.visibleSwaps).toBe(0);
          expect(furthest).toBeLessThanOrEqual(2 * (apart[which] as number) + 1e-6);
        },
      ),
      { seed: PROPERTY_SEED, numRuns: propertyRuns({ full: 150, quick: 40 }) },
    );
  });
});
