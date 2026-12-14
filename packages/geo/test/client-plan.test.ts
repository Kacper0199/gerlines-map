import { describe, expect, it } from "vitest";
import {
  dynamicsFor,
  FRAME_CATEGORIES,
  type MotionStop,
  motionPlanOf,
  reversesAt,
} from "../src/client-plan.ts";
import { buildMotionPlan, type MotionPlan, planSpeed } from "../src/plan.ts";
import { CATEGORY_DYNAMICS } from "../src/profile.ts";
import { createShape } from "../src/shape.ts";

const stop = (s: number, arrival: number, departure: number, cancelled = false): MotionStop => ({
  s,
  arrival,
  departure,
  cancelled,
});

describe("dynamicsFor", () => {
  it("uses the kernel dynamics of every category the kernel knows", () => {
    for (const category of ["hsr", "ld", "night", "rfast", "reg", "sbahn"] as const) {
      expect(dynamicsFor(category)).toBe(CATEGORY_DYNAMICS[category]);
    }
  });

  it("falls back to regional dynamics for the other frame categories", () => {
    for (const category of ["unknown", "urban", "bus"] as const) {
      expect(dynamicsFor(category)).toBe(CATEGORY_DYNAMICS.reg);
    }
  });

  it("covers every frame category", () => {
    expect(FRAME_CATEGORIES).toHaveLength(9);
    for (const category of FRAME_CATEGORIES)
      expect(dynamicsFor(category).maxSpeed).toBeGreaterThan(0);
  });
});

describe("motionPlanOf", () => {
  const stops = [stop(0, 1000, 1000), stop(12_000, 1400, 1460, true), stop(30_000, 1900, 1900)];

  it("leaves cancelled stops out", () => {
    const plan = motionPlanOf(stops, "reg", 30_000);
    const expected = buildMotionPlan({
      stops: [
        { s: 0, arrival: 1000, departure: 1000 },
        { s: 30_000, arrival: 1900, departure: 1900 },
      ],
      dynamics: CATEGORY_DYNAMICS.reg,
      shapeLength: 30_000,
    });
    expect(plan?.legs).toEqual(expected.legs);
  });

  it("is null when fewer than two served stops remain", () => {
    expect(
      motionPlanOf([stops[0] as MotionStop, stops[1] as MotionStop], "hsr", 30_000),
    ).toBeNull();
    expect(motionPlanOf([], "hsr", 30_000)).toBeNull();
  });

  it("uses the dynamics of the category", () => {
    const served = [stop(0, 1000, 1000), stop(60_000, 2500, 2500)];
    const hsr = motionPlanOf(served, "hsr", 60_000);
    const bus = motionPlanOf(served, "bus", 60_000);
    const reg = motionPlanOf(served, "reg", 60_000);
    expect(bus?.legs).toEqual(reg?.legs);
    expect(hsr?.legs).not.toEqual(reg?.legs);
  });
});

const arcsOf = (plan: MotionPlan | null) =>
  plan ? [plan.legs[0]?.s0, ...plan.legs.map((leg) => leg.s1)] : [];

const outAndBack = (apex: number) =>
  createShape({ x: [0, apex, 0], y: [0, 0, 8], s: [0, apex, 2 * apex] });

describe("reversesAt", () => {
  const shape = outAndBack(12_000);

  it("finds the track running back on itself at and near the turning point", () => {
    expect(reversesAt(shape, 12_000)).toBe(true);
    expect(reversesAt(shape, 11_990)).toBe(true);
    expect(reversesAt(shape, 12_010)).toBe(true);
  });

  it("finds none away from the turning point, on a straight line or at a right angle", () => {
    expect(reversesAt(shape, 11_980)).toBe(false);
    expect(reversesAt(shape, 6000)).toBe(false);
    expect(reversesAt(createShape({ x: [0, 30_000], y: [0, 0] }), 12_000)).toBe(false);
    const corner = createShape({ x: [0, 1000, 1000], y: [0, 0, 1000], s: [0, 1000, 2000] });
    expect(reversesAt(corner, 1000)).toBe(false);
  });

  it("finds none at either end of the shape", () => {
    expect(reversesAt(shape, 0)).toBe(false);
    expect(reversesAt(shape, 24_000)).toBe(false);
  });
});

describe("motionPlanOf on a shape that reverses at a cancelled stop", () => {
  const shape = outAndBack(12_000);
  const stops = [stop(0, 1000, 1000), stop(12_000, 1400, 1400, true), stop(24_000, 1900, 1900)];

  it("stops the train where the track reverses instead of running through the turn", () => {
    const plan = motionPlanOf(stops, "hsr", 24_000, shape);
    expect(arcsOf(plan)).toEqual([0, 12_000, 24_000]);
    expect(planSpeed(plan as MotionPlan, 1400)).toBe(0);
    const through = motionPlanOf(stops, "hsr", 24_000);
    expect(arcsOf(through)).toEqual([0, 24_000]);
    expect(planSpeed(through as MotionPlan, 1400)).toBeGreaterThan(20);
  });

  it("keeps the stop as a halt at its pass time without a dwell", () => {
    const plan = motionPlanOf(
      [stop(0, 1000, 1000), stop(12_000, 1400, 1460, true), stop(24_000, 1900, 1900)],
      "hsr",
      24_000,
      shape,
    );
    expect(plan?.legs[0]?.tArr).toBe(1400);
    expect(plan?.legs[1]?.tDep).toBe(1400);
  });

  it("still leaves out a cancelled stop where the track goes on", () => {
    const straight = createShape({ x: [0, 30_000], y: [0, 0] });
    const plan = motionPlanOf(
      [stop(0, 1000, 1000), stop(12_000, 1400, 1460, true), stop(30_000, 1900, 1900)],
      "reg",
      30_000,
      straight,
    );
    expect(arcsOf(plan)).toEqual([0, 30_000]);
  });

  it("adds no halt beyond the last served stop or before the first", () => {
    const tail = motionPlanOf(
      [stop(0, 1000, 1000), stop(6000, 1300, 1300), stop(12_000, 1600, 1600, true)],
      "hsr",
      24_000,
      shape,
    );
    expect(arcsOf(tail)).toEqual([0, 6000]);
    const head = motionPlanOf(
      [stop(12_000, 900, 900, true), stop(18_000, 1300, 1300), stop(24_000, 1600, 1600)],
      "hsr",
      24_000,
      shape,
    );
    expect(arcsOf(head)).toEqual([18_000, 24_000]);
  });
});
