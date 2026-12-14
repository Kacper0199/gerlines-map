import { readdirSync, readFileSync } from "node:fs";
import {
  createShape,
  createShapeSample,
  DEFAULT_CONTINUITY,
  groundDistance,
  MotionFleet,
  type Shape,
  sampleShape,
} from "@gerlines/geo";
import { motionPlanOf } from "@gerlines/geo/client-plan";
import { decodeShapePack, type ShapeRecord, shapePackToObject } from "@gerlines/live-frame";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type SimplifyLimits, simplifyShape } from "./simplify.ts";

const LIMITS: SimplifyLimits = { tolerance: 5, heightTolerance: 2, minChordShare: 0.97 };
const FIXTURE = new URL("../../../../apps/web/e2e/fixture/data/live/s/3/", import.meta.url);
const ORIGIN_X = 1_113_194;
const ORIGIN_Y = 6_800_125;
const MERCATOR_PER_GROUND = 1 / 0.6157;

const cm = (value: number) => Math.round(value * 100) / 100;

/** A record through ground-metre points near 52 degrees north, with M measured along them as a pack holds it. */
function recordOf(
  points: readonly (readonly [number, number, number?])[],
  stops: readonly number[] = [],
): ShapeRecord {
  const x = points.map(([east]) => cm(ORIGIN_X + east * MERCATOR_PER_GROUND));
  const y = points.map(([, north]) => cm(ORIGIN_Y + north * MERCATOR_PER_GROUND));
  const m = [0];
  for (let i = 1; i < x.length; i++) {
    const step = groundDistance(
      x[i - 1] as number,
      y[i - 1] as number,
      x[i] as number,
      y[i] as number,
    );
    m.push(cm((m[i - 1] as number) + step));
  }
  const length = m[m.length - 1] as number;
  return {
    hash: "ab".repeat(32),
    number: 7,
    x,
    y,
    z: points.every(([, , height]) => height !== undefined)
      ? points.map(([, , height]) => Math.fround(cm(height as number)))
      : null,
    m,
    length,
    stops: stops.map((share) => cm(share * length)),
    tunnels: [],
  };
}

const kernelShape = (record: ShapeRecord): Shape =>
  createShape({ x: record.x, y: record.y, s: record.m, ...(record.z ? { z: record.z } : {}) });

/** Arc lengths where the two polylines can differ most: every vertex of either and points between. */
function probeArcs(full: ShapeRecord, lite: ShapeRecord): number[] {
  const arcs = [...new Set([...full.m, ...lite.m, ...full.stops])].sort((a, b) => a - b);
  const between = arcs.slice(1).flatMap((arc, i) => {
    const from = arcs[i] as number;
    return [from + (arc - from) / 3, from + ((arc - from) * 2) / 3];
  });
  return [...arcs, ...between];
}

function deviation(full: ShapeRecord, lite: ShapeRecord) {
  const a = kernelShape(full);
  const b = kernelShape(lite);
  const onA = createShapeSample();
  const onB = createShapeSample();
  let distance = 0;
  let height = 0;
  for (const s of probeArcs(full, lite)) {
    sampleShape(a, s, onA);
    sampleShape(b, s, onB);
    distance = Math.max(distance, groundDistance(onA.x, onA.y, onB.x, onB.y));
    height = Math.max(height, Math.abs(onA.z - onB.z));
  }
  return { distance, height, lengths: [a.length, b.length] as const };
}

function arc(radius: number, sweep: number, spacing: number): [number, number][] {
  const steps = Math.ceil((radius * sweep) / spacing);
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = (sweep * i) / steps;
    return [radius * Math.sin(angle), radius * (1 - Math.cos(angle))];
  });
}

function fixtureShapes(): ShapeRecord[] {
  return readdirSync(FIXTURE)
    .filter((name) => name.endsWith(".bin"))
    .flatMap(
      (name) =>
        shapePackToObject(decodeShapePack(new Uint8Array(readFileSync(new URL(name, FIXTURE)))))
          .shapes,
    );
}

describe("simplifyShape", () => {
  it("keeps only the ends of a straight track", () => {
    const record = recordOf(Array.from({ length: 50 }, (_, i) => [i * 40, i * 25]));
    const lite = simplifyShape(record, LIMITS);
    expect(lite.x).toHaveLength(2);
    expect(lite.m).toEqual([0, record.length]);
    expect(lite.length).toBe(record.length);
  });

  it("keeps every kept vertex with its own coordinates and arc length", () => {
    const record = recordOf(
      arc(300, 2.4, 10).map(([east, north], i) => [east, north, 120 + Math.sin(i / 9) * 6]),
      [0, 0.37, 1],
    );
    const lite = simplifyShape(record, LIMITS);
    expect(lite.x.length).toBeLessThan(record.x.length / 3);
    let from = 0;
    lite.m.forEach((arcLength, k) => {
      const at = record.m.indexOf(arcLength, from);
      expect(at).toBeGreaterThanOrEqual(from);
      expect([lite.x[k], lite.y[k], lite.z?.[k]]).toEqual([
        record.x[at],
        record.y[at],
        record.z?.[at],
      ]);
      from = at + 1;
    });
    expect(lite.simplified).toBe(true);
    expect(lite.hash).toBe(record.hash);
    expect(lite.number).toBe(record.number);
    expect(lite.stops).toBe(record.stops);
    expect(lite.tunnels).toBe(record.tunnels);
  });

  it("stays within the limits at every arc length of a curve and uses most of them", () => {
    const record = recordOf(arc(300, 2.4, 10));
    const { distance, lengths } = deviation(record, simplifyShape(record, LIMITS));
    expect(distance).toBeLessThanOrEqual(LIMITS.tolerance);
    expect(distance).toBeGreaterThan(LIMITS.tolerance / 3);
    expect(lengths[1]).toBe(lengths[0]);
  });

  it("draws a train at a stop exactly where the original does", () => {
    const record = recordOf(arc(250, 2, 8), [0, 0.211, 0.5, 0.83, 1]);
    const lite = simplifyShape(record, LIMITS);
    const a = kernelShape(record);
    const b = kernelShape(lite);
    const onA = createShapeSample();
    const onB = createShapeSample();
    for (const stop of record.stops) {
      sampleShape(a, stop, onA);
      sampleShape(b, stop, onB);
      expect([onB.x, onB.y]).toEqual([onA.x, onA.y]);
    }
  });

  it("keeps the tip of a reversal", () => {
    const out = Array.from({ length: 30 }, (_, i): [number, number] => [i * 20, 0]);
    const back = Array.from({ length: 29 }, (_, i): [number, number] => [560 - i * 20, 0.5]);
    const record = recordOf([...out, ...back]);
    const lite = simplifyShape(record, LIMITS);
    expect(lite.x).toContain(record.x[29]);
    expect(deviation(record, lite).distance).toBeLessThanOrEqual(LIMITS.tolerance);
  });

  it("does not shorten a detour smaller than the tolerance into a stretch drawn too slowly", () => {
    const record = recordOf([
      [0, 0],
      [30, 0],
      [30, 3],
      [30.5, 0],
      [60, 0],
    ]);
    const lite = simplifyShape(record, LIMITS);
    for (let k = 1; k < lite.x.length; k++) {
      const chord = groundDistance(
        lite.x[k - 1] as number,
        lite.y[k - 1] as number,
        lite.x[k] as number,
        lite.y[k] as number,
      );
      const arcLength = (lite.m[k] as number) - (lite.m[k - 1] as number);
      const original =
        record.m.indexOf(lite.m[k] as number) - record.m.indexOf(lite.m[k - 1] as number);
      if (original > 1) expect(chord / arcLength).toBeGreaterThanOrEqual(LIMITS.minChordShare);
    }
    expect(lite.x.length).toBeGreaterThan(2);
  });

  it("judges the vertices the kernel keeps when two share an arc length", () => {
    const record = recordOf(arc(300, 1.2, 10));
    const at = 17;
    const doubled: ShapeRecord = {
      ...record,
      x: [...record.x.slice(0, at + 1), (record.x[at] as number) + 0.01, ...record.x.slice(at + 1)],
      y: [...record.y.slice(0, at + 1), record.y[at] as number, ...record.y.slice(at + 1)],
      m: [...record.m.slice(0, at + 1), record.m[at] as number, ...record.m.slice(at + 1)],
    };
    const ending: ShapeRecord = {
      ...doubled,
      x: [...doubled.x, (doubled.x.at(-1) as number) + 0.01],
      y: [...doubled.y, doubled.y.at(-1) as number],
      m: [...doubled.m, doubled.m.at(-1) as number],
    };
    const lite = simplifyShape(ending, LIMITS);
    expect(deviation(ending, lite).distance).toBeLessThanOrEqual(LIMITS.tolerance);
    expect(lite.x.at(-1)).toBe(ending.x.at(-1));
    expect(lite.m.at(-1)).toBe(ending.length);
  });

  it("returns the shape itself when no vertex can go", () => {
    const zigzag = recordOf(Array.from({ length: 12 }, (_, i) => [i * 30, i % 2 === 0 ? 0 : 20]));
    expect(simplifyShape(zigzag, LIMITS)).toBe(zigzag);
    const two = recordOf([
      [0, 0],
      [500, 100],
    ]);
    expect(simplifyShape(two, LIMITS)).toBe(two);
  });

  it("refuses limits that are not above 0", () => {
    const record = recordOf(arc(300, 1, 10));
    expect(() => simplifyShape(record, { ...LIMITS, tolerance: 0 })).toThrow(RangeError);
    expect(() => simplifyShape(record, { ...LIMITS, heightTolerance: Number.NaN })).toThrow(
      RangeError,
    );
  });

  it("holds its limits on any track with heights", () => {
    const step = fc.record({
      turn: fc.double({ min: -0.5, max: 0.5, noNaN: true }),
      length: fc.double({ min: 0.02, max: 400, noNaN: true }),
      climb: fc.double({ min: -3, max: 3, noNaN: true }),
    });
    fc.assert(
      fc.property(
        fc.array(step, { minLength: 2, maxLength: 120 }),
        fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { maxLength: 6 }),
        fc.constantFrom(1, 5, 12),
        fc.constantFrom(0.5, 2),
        (steps, stops, tolerance, heightTolerance) => {
          let heading = 0;
          let east = 0;
          let north = 0;
          let height = 300;
          const points: [number, number, number][] = [[0, 0, height]];
          for (const { turn, length, climb } of steps) {
            heading += turn;
            east += Math.cos(heading) * length;
            north += Math.sin(heading) * length;
            height += climb;
            points.push([east, north, height]);
          }
          const record = recordOf(
            points,
            [...stops].sort((a, b) => a - b),
          );
          if (record.length === 0) return;
          const limits = { tolerance, heightTolerance, minChordShare: 0.97 };
          const lite = simplifyShape(record, limits);
          const { distance, height: off, lengths } = deviation(record, lite);
          expect(distance).toBeLessThanOrEqual(tolerance);
          expect(off).toBeLessThanOrEqual(heightTolerance + 1e-3);
          expect(lengths[1]).toBe(lengths[0]);
          expect(lite.m.at(-1)).toBe(record.length);
        },
      ),
      { numRuns: 300, seed: 20261207 },
    );
  });

  it("holds its limits on recorded shapes and drops most of their vertices", () => {
    const shapes = fixtureShapes();
    expect(shapes.length).toBeGreaterThan(10);
    let before = 0;
    let after = 0;
    for (const record of shapes) {
      const lite = simplifyShape(record, LIMITS);
      before += record.x.length;
      after += lite.x.length;
      const { distance, height, lengths } = deviation(record, lite);
      expect(distance).toBeLessThanOrEqual(LIMITS.tolerance);
      expect(height).toBeLessThanOrEqual(LIMITS.heightTolerance + 1e-3);
      expect(lengths[1]).toBe(lengths[0]);
    }
    expect(after / before).toBeLessThan(0.5);
  });

  it("moves a train along the simplified shape by the same arc length, frame for frame", () => {
    const record = fixtureShapes().reduce((a, b) => (b.x.length > a.x.length ? b : a));
    const lite = simplifyShape(record, LIMITS);
    expect(lite.x.length).toBeLessThan(record.x.length);
    let clock = 1_000;
    const stops = record.stops.map((s, i) => {
      clock += i === 0 ? 0 : (s - (record.stops[i - 1] as number)) / 22 + 90;
      const arrival = clock;
      clock += 30;
      return { s, arrival, departure: clock, cancelled: false };
    });
    const fleets = [record, lite].map((shape) => {
      const fleet = new MotionFleet();
      const kernel = kernelShape(shape);
      const plan = motionPlanOf(stops, "reg", kernel.length);
      if (!plan) throw new Error("no plan");
      return { fleet, slot: fleet.add(kernel, plan, 990) };
    });
    const [full, simple] = fleets as [(typeof fleets)[0], (typeof fleets)[0]];
    let furthest = 0;
    let moved = 0;
    for (let t = 990; t < clock + 60; t += 1 / 30) {
      full.fleet.advance(t);
      simple.fleet.advance(t);
      const s = full.fleet.s[full.slot] as number;
      expect(simple.fleet.s[simple.slot]).toBe(s);
      expect(simple.fleet.v[simple.slot]).toBe(full.fleet.v[full.slot]);
      moved = Math.max(moved, s);
      furthest = Math.max(
        furthest,
        groundDistance(
          full.fleet.x[full.slot] as number,
          full.fleet.y[full.slot] as number,
          simple.fleet.x[simple.slot] as number,
          simple.fleet.y[simple.slot] as number,
        ),
      );
    }
    expect(moved).toBeGreaterThan(record.length * 0.9);
    expect(furthest).toBeLessThanOrEqual(LIMITS.tolerance);
    expect(furthest).toBeGreaterThan(DEFAULT_CONTINUITY.trackTolerance);
  });
});
