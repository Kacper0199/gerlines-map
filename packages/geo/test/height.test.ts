import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { heightIntegral, meanHeight } from "../src/height.ts";
import { createShape, createShapeSample, type Shape, sampleShape, vertexS } from "../src/shape.ts";
import { FRANKFURT_MERCATOR, PROPERTY_SEED } from "./arbitraries.ts";

const { x: X0, y: Y0 } = FRANKFURT_MERCATOR;
const WINDOW = 200;

function profileShape(s: readonly number[], z: readonly number[]): Shape {
  return createShape({ x: s.map((value) => X0 + 1.55 * value), y: s.map(() => Y0), z, s });
}

function rawHeight(shape: Shape, s: number): number {
  const sample = createShapeSample();
  sampleShape(shape, s, sample);
  return sample.z;
}

function numericMean(shape: Shape, s: number, window: number): number {
  const half = Math.min(window / 2, s, shape.length - s);
  if (!(half > 0)) return rawHeight(shape, s);
  const steps = 4000;
  let sum = 0;
  for (let k = 0; k < steps; k++)
    sum += rawHeight(shape, s - half + ((k + 0.5) / steps) * 2 * half);
  return sum / steps;
}

interface Profile {
  readonly s: number[];
  readonly z: number[];
}

const profile: fc.Arbitrary<Profile> = fc
  .array(
    fc.record({
      length: fc.oneof(
        fc.double({ min: 0.5, max: 30, noNaN: true }),
        fc.double({ min: 30, max: 900, noNaN: true }),
      ),
      rise: fc.oneof(
        fc.double({ min: -0.04, max: 0.04, noNaN: true }),
        fc.double({ min: -6, max: 6, noNaN: true }),
      ),
    }),
    { minLength: 2, maxLength: 50 },
  )
  .map((steps) => {
    const s = [0];
    const z = [300];
    for (const step of steps) {
      s.push((s[s.length - 1] as number) + step.length);
      z.push(Math.fround((z[z.length - 1] as number) + step.rise * step.length));
    }
    return { s, z };
  });

function steepest(shape: Profile): number {
  let grade = 0;
  for (let i = 1; i < shape.s.length; i++) {
    const run = (shape.s[i] as number) - (shape.s[i - 1] as number);
    grade = Math.max(grade, Math.abs((shape.z[i] as number) - (shape.z[i - 1] as number)) / run);
  }
  return grade;
}

const along = fc.double({ min: 0, max: 1, noNaN: true });
const RUNS = { numRuns: 300, seed: PROPERTY_SEED };

describe("heightIntegral", () => {
  it("holds the area under the height profile up to every vertex", () => {
    const shape = profileShape([0, 100, 300], [10, 30, 30]);
    expect(Array.from(heightIntegral(shape))).toEqual([0, 2000, 8000]);
  });

  it("is computed once for a shape", () => {
    const shape = profileShape([0, 100, 300], [10, 30, 30]);
    expect(heightIntegral(shape)).toBe(heightIntegral(shape));
  });
});

describe("meanHeight", () => {
  it("is the baked height on a track of one grade", () => {
    const shape = profileShape([0, 400, 1000, 2500], [100, 108, 120, 150]);
    for (const s of [0, 1, 99, 100, 399, 400, 777, 2400, 2499, 2500]) {
      expect(meanHeight(shape, s, WINDOW)).toBeCloseTo(100 + 0.02 * s, 9);
    }
  });

  it("rounds a change of grade over the window and leaves the track beyond it alone", () => {
    const shape = profileShape([0, 1000, 2000], [100, 100, 140]);
    expect(meanHeight(shape, 899, WINDOW)).toBeCloseTo(100, 9);
    expect(meanHeight(shape, 1000, WINDOW)).toBeCloseTo(100 + (0.04 * 100) / 4, 9);
    expect(meanHeight(shape, 1101, WINDOW)).toBeCloseTo(100 + 0.04 * 101, 9);
  });

  it("turns a step of the baked height into a ramp across the window", () => {
    const shape = profileShape([0, 1000, 1000.5, 2000], [100, 100, 112, 112]);
    const before = meanHeight(shape, 950, WINDOW);
    const after = meanHeight(shape, 1050, WINDOW);
    expect(before).toBeGreaterThan(100);
    expect(after).toBeLessThan(112);
    expect((after - before) / 100).toBeCloseTo(12 / WINDOW, 2);
  });

  it("stands on the baked height at both ends of the shape and with no window", () => {
    const shape = profileShape([0, 40, 90, 400], [12, 20, 15, 31]);
    expect(meanHeight(shape, 0, WINDOW)).toBe(12);
    expect(meanHeight(shape, 400, WINDOW)).toBe(31);
    expect(meanHeight(shape, 60, 0)).toBeCloseTo(rawHeight(shape, 60), 9);
    expect(meanHeight(shape, -5, WINDOW)).toBe(12);
    expect(meanHeight(shape, 405, WINDOW)).toBe(31);
  });

  it("takes any hint for the segment", () => {
    const shape = profileShape([0, 40, 90, 400, 900], [12, 20, 15, 31, 2]);
    for (const hint of [-3, 0, 1, 2, 3, 99]) {
      expect(meanHeight(shape, 380, WINDOW, hint)).toBe(meanHeight(shape, 380, WINDOW));
    }
  });

  it("is the mean of the baked height over the window, shortened to reach neither end", () => {
    fc.assert(
      fc.property(profile, along, (spec, share) => {
        const shape = profileShape(spec.s, spec.z);
        const s = share * shape.length;
        const expected = numericMean(shape, s, WINDOW);
        expect(Math.abs(meanHeight(shape, s, WINDOW) - expected)).toBeLessThan(
          1e-6 + 1e-3 * steepest(spec),
        );
      }),
      RUNS,
    );
  });

  it("stays between the lowest and the highest baked height of its window", () => {
    fc.assert(
      fc.property(profile, along, (spec, share) => {
        const shape = profileShape(spec.s, spec.z);
        const s = share * shape.length;
        const half = Math.min(WINDOW / 2, s, shape.length - s);
        let low = Math.min(rawHeight(shape, s - half), rawHeight(shape, s + half));
        let high = Math.max(rawHeight(shape, s - half), rawHeight(shape, s + half));
        for (let i = 0; i < shape.vertexCount; i++) {
          const at = vertexS(shape, i);
          if (at < s - half || at > s + half) continue;
          low = Math.min(low, spec.z[i] as number);
          high = Math.max(high, spec.z[i] as number);
        }
        const mean = meanHeight(shape, s, WINDOW);
        expect(mean).toBeGreaterThanOrEqual(low - 1e-9);
        expect(mean).toBeLessThanOrEqual(high + 1e-9);
      }),
      RUNS,
    );
  });

  it("never climbs or falls faster than the steepest baked grade", () => {
    fc.assert(
      fc.property(profile, along, along, (spec, a, b) => {
        const shape = profileShape(spec.s, spec.z);
        const from = a * shape.length;
        const to = b * shape.length;
        const change = Math.abs(meanHeight(shape, to, WINDOW) - meanHeight(shape, from, WINDOW));
        expect(change).toBeLessThanOrEqual(steepest(spec) * Math.abs(to - from) + 1e-9);
      }),
      RUNS,
    );
  });

  it("away from the ends its grade is the rise across the window, so a step of any height is a ramp", () => {
    fc.assert(
      fc.property(
        profile,
        along,
        fc.double({ min: 0.01, max: 2, noNaN: true }),
        (spec, a, step) => {
          const shape = profileShape(spec.s, spec.z);
          fc.pre(shape.length > WINDOW + 2 * step);
          const s = WINDOW / 2 + a * (shape.length - WINDOW - step);
          const rise = meanHeight(shape, s + step, WINDOW) - meanHeight(shape, s, WINDOW);
          const range = Math.max(...spec.z) - Math.min(...spec.z);
          expect(Math.abs(rise)).toBeLessThanOrEqual((range / WINDOW) * step * (1 + 1e-6) + 1e-9);
        },
      ),
      RUNS,
    );
  });

  it("has no kink: its grade changes by at most twice the steepest baked grade per window length", () => {
    fc.assert(
      fc.property(
        profile,
        along,
        fc.double({ min: 0.05, max: 1.5, noNaN: true }),
        (spec, a, step) => {
          const shape = profileShape(spec.s, spec.z);
          fc.pre(shape.length > WINDOW + 4 * step);
          const s = WINDOW / 2 + step + a * (shape.length - WINDOW - 2 * step);
          const bend =
            meanHeight(shape, s + step, WINDOW) -
            2 * meanHeight(shape, s, WINDOW) +
            meanHeight(shape, s - step, WINDOW);
          const bound = ((2 * steepest(spec)) / WINDOW) * step * step;
          expect(Math.abs(bend)).toBeLessThanOrEqual(bound * (1 + 1e-6) + 1e-9);
        },
      ),
      RUNS,
    );
  });

  it("keeps a track that only climbs climbing", () => {
    const climbing = profile.map((spec) => {
      const z = [spec.z[0] as number];
      for (let i = 1; i < spec.z.length; i++) {
        z.push(
          Math.fround(
            (z[i - 1] as number) + Math.abs((spec.z[i] as number) - (spec.z[i - 1] as number)),
          ),
        );
      }
      return { s: spec.s, z };
    });
    fc.assert(
      fc.property(climbing, along, along, (spec, a, b) => {
        const shape = profileShape(spec.s, spec.z);
        const from = Math.min(a, b) * shape.length;
        const to = Math.max(a, b) * shape.length;
        expect(meanHeight(shape, to, WINDOW)).toBeGreaterThanOrEqual(
          meanHeight(shape, from, WINDOW) - 1e-9,
        );
      }),
      RUNS,
    );
  });

  it("lies no further from the baked height than a quarter window of the steepest grade", () => {
    fc.assert(
      fc.property(profile, along, (spec, share) => {
        const shape = profileShape(spec.s, spec.z);
        const s = share * shape.length;
        const away = Math.abs(meanHeight(shape, s, WINDOW) - rawHeight(shape, s));
        expect(away).toBeLessThanOrEqual((steepest(spec) * WINDOW) / 4 + 1e-9);
      }),
      RUNS,
    );
  });
});
