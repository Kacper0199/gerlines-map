import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MotionFleet } from "../src/fleet.ts";
import { meanHeight } from "../src/height.ts";
import { groundDistance } from "../src/mercator.ts";
import { buildMotionPlan, type MotionPlan } from "../src/plan.ts";
import { createShape, createShapeSample, type Shape, sampleShape } from "../src/shape.ts";
import { FRANKFURT_MERCATOR, PROPERTY_SEED } from "./arbitraries.ts";

const { x: X0, y: Y0 } = FRANKFURT_MERCATOR;
const MERCATOR_PER_GROUND = 1 / groundDistance(X0, Y0, X0 + 1, Y0);
const DYNAMICS = { maxSpeed: 44, acceleration: 0.7, deceleration: 0.8 };
const WINDOW = 200;
const FRAME = 1 / 60;

function track(s: readonly number[], z: readonly number[]): Shape {
  return createShape({
    x: s.map((value) => X0 + value * MERCATOR_PER_GROUND),
    y: s.map(() => Y0),
    z,
    s,
  });
}

function run(shape: Shape, start = 0): MotionPlan {
  return buildMotionPlan({
    stops: [
      { s: 0, departure: start },
      { s: shape.length, arrival: start + shape.length / 30 + 60 },
    ],
    dynamics: DYNAMICS,
    shapeLength: shape.length,
  });
}

function bakedHeight(shape: Shape, s: number): number {
  const sample = createShapeSample();
  sampleShape(shape, s, sample);
  return sample.z;
}

/** A level track with one step of `rise` metres over half a metre, 3 km in, as an elevation model makes at a portal. */
function stepped(rise: number): Shape {
  return track(
    [0, 1500, 3000, 3000.5, 4500, 6000],
    [200, 200, 200, 200 + rise, 200 + rise, 200 + rise],
  );
}

const rough: fc.Arbitrary<Shape> = fc
  .array(
    fc.record({
      length: fc.oneof(
        fc.double({ min: 2, max: 40, noNaN: true }),
        fc.double({ min: 40, max: 600, noNaN: true }),
      ),
      rise: fc.oneof(
        fc.double({ min: -0.03, max: 0.03, noNaN: true }),
        fc.double({ min: -3, max: 3, noNaN: true }),
      ),
    }),
    { minLength: 8, maxLength: 40 },
  )
  .map((steps) => {
    const s = [0];
    const z = [400];
    for (const step of steps) {
      s.push((s[s.length - 1] as number) + step.length);
      z.push(Math.fround((z[z.length - 1] as number) + step.rise * step.length));
    }
    return track(s, z);
  });

function steepest(shape: Shape): number {
  let grade = 0;
  for (let i = 1; i < shape.vertexCount; i++) {
    const run = (shape.records[i * 5] as number) - (shape.records[(i - 1) * 5] as number);
    const rise =
      (shape.attributes[i * 10 + 6] as number) - (shape.attributes[(i - 1) * 10 + 6] as number);
    grade = Math.max(grade, Math.abs(rise) / run);
  }
  return grade;
}

/** A train run over a shape frame by frame: where it stood and how high it was drawn, away from both ends and while it moved. */
function interiorRun(shape: Shape): { places: number[]; heights: number[] } {
  const fleet = new MotionFleet();
  fleet.heightWindow = WINDOW;
  const slot = fleet.add(shape, run(shape), 0);
  const places: number[] = [];
  const heights: number[] = [];
  for (let now = FRAME; now < 400; now += FRAME) {
    fleet.advance(now);
    const place = fleet.s[slot] as number;
    const inside = place > WINDOW / 2 && place < shape.length - WINDOW / 2;
    const moved = place - (places[places.length - 1] ?? Number.NEGATIVE_INFINITY) >= 1e-3;
    if (inside && moved) {
      places.push(place);
      heights.push(fleet.z[slot] as number);
    }
  }
  return { places, heights };
}

describe("MotionFleet height", () => {
  it("draws the baked height while no window is set", () => {
    const shape = stepped(12);
    const fleet = new MotionFleet();
    const slot = fleet.add(shape, run(shape), 0);
    for (let now = 0; now < 120; now += FRAME) {
      fleet.advance(now);
      expect(fleet.z[slot]).toBeCloseTo(bakedHeight(shape, fleet.s[slot] as number), 9);
    }
  });

  it("draws the mean height over its window at the train's place in every frame", () => {
    const shape = stepped(12);
    const fleet = new MotionFleet();
    fleet.heightWindow = WINDOW;
    const slot = fleet.add(shape, run(shape), 0);
    expect(fleet.z[slot]).toBe(200);
    for (let now = 0; now < 200; now += FRAME) {
      fleet.advance(now);
      expect(fleet.z[slot]).toBeCloseTo(meanHeight(shape, fleet.s[slot] as number, WINDOW), 9);
    }
    expect(fleet.s[slot]).toBeGreaterThan(3500);
  });

  it("takes a 12 m step of the baked height as a ramp: the height changes by centimetres a frame, not by metres", () => {
    const shape = stepped(12);
    const steps = (window: number): number => {
      const fleet = new MotionFleet();
      fleet.heightWindow = window;
      const slot = fleet.add(shape, run(shape), 0);
      let most = 0;
      let last = fleet.z[slot] as number;
      for (let now = 0; now < 200; now += FRAME) {
        fleet.advance(now);
        most = Math.max(most, Math.abs((fleet.z[slot] as number) - last));
        last = fleet.z[slot] as number;
      }
      expect(last).toBeCloseTo(212, 6);
      return most;
    };
    expect(steps(0)).toBeGreaterThan(6);
    const topSpeedStep = DYNAMICS.maxSpeed * 1.1 * FRAME;
    expect(steps(WINDOW)).toBeLessThanOrEqual((12 / WINDOW) * topSpeedStep + 1e-9);
  });

  it("rejects a window that is negative or not finite", () => {
    const fleet = new MotionFleet();
    expect(() => {
      fleet.heightWindow = -1;
    }).toThrow(RangeError);
    expect(() => {
      fleet.heightWindow = Number.NaN;
    }).toThrow(RangeError);
    fleet.heightWindow = 0;
    expect(fleet.heightWindow).toBe(0);
  });

  it("on any track the drawn height has no kink: its change from frame to frame changes by a bounded amount", () => {
    fc.assert(
      fc.property(rough, (shape) => {
        const { places, heights } = interiorRun(shape);
        const grade = steepest(shape);
        for (let i = 2; i < places.length; i++) {
          const before = (places[i - 1] as number) - (places[i - 2] as number);
          const run = (places[i] as number) - (places[i - 1] as number);
          const rise = (heights[i] as number) - (heights[i - 1] as number);
          const riseBefore = (heights[i - 1] as number) - (heights[i - 2] as number);
          expect(Math.abs(rise)).toBeLessThanOrEqual(grade * run + 1e-9);
          const bend = Math.abs(rise - (riseBefore * run) / before);
          const bound = ((2 * grade) / WINDOW) * run * (before + run);
          expect(bend).toBeLessThanOrEqual(bound * (1 + 1e-6) + 1e-7);
        }
      }),
      { numRuns: 60, seed: PROPERTY_SEED },
    );
  });

  it("keeps the drawn height when a shape of the same track replaces the one under the train", () => {
    const s = Array.from({ length: 121 }, (_, i) => i * 50);
    const z = s.map((value, i) => 300 + 4 * Math.sin(value / 180) + (i % 2 === 0 ? 0 : 1.5));
    const full = track(s, z);
    const every = s.filter((_, i) => i % 4 === 0);
    const lite = track(
      every,
      every.map((value) => z[s.indexOf(value)] as number),
    );
    const fleet = new MotionFleet();
    fleet.heightWindow = WINDOW;
    const slot = fleet.add(lite, run(lite), 0);
    let now = 0;
    for (; now < 60; now += FRAME) fleet.advance(now);
    const before = fleet.z[slot] as number;
    const place = fleet.s[slot] as number;
    expect(Math.abs(meanHeight(full, place, WINDOW) - before)).toBeGreaterThan(0.01);
    expect(fleet.refine(slot, full)).toBe("glide");
    expect(fleet.z[slot]).toBeCloseTo(before, 9);
    let last = before;
    for (let n = 0; n < 60 * 6; n++) {
      now += FRAME;
      fleet.advance(now);
      expect(Math.abs((fleet.z[slot] as number) - last)).toBeLessThan(0.1);
      last = fleet.z[slot] as number;
    }
    expect(fleet.settling(slot)).toBe(false);
    expect(fleet.z[slot]).toBeCloseTo(meanHeight(full, fleet.s[slot] as number, WINDOW), 9);
  });
});
