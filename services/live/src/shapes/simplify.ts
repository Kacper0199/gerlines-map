import type { ShapeRecord } from "@gerlines/live-frame";

/**
 * Limits of a simplified shape against its original, both evaluated as the client's kernel does:
 * a point at arc length s lies between the two vertices around s, at the share of their M.
 */
export interface SimplifyLimits {
  /** Largest ground distance in metres between the two points at any arc length. */
  readonly tolerance: number;
  /** Largest height difference in metres between the two points at any arc length. */
  readonly heightTolerance: number;
  /**
   * Smallest chord length over arc length of a kept segment that replaces several: the drawn
   * speed along it is the true speed times this share, so it bounds the speed step at a vertex.
   */
  readonly minChordShare: number;
}

/**
 * The default limits of pack sets: 5 m is under one pixel up to zoom 13 at 51 degrees north, where
 * the client starts to read the full shapes of what is in view; 2 m in height is below the noise
 * of the baked elevation; a chord of 97 % of its arc keeps the drawn speed within 3 %.
 */
export const PACK_SET_LIMITS: SimplifyLimits = {
  tolerance: 5,
  heightTolerance: 2,
  minChordShare: 0.97,
};

const WGS84_A = 6378137;
const WGS84_E2 = 0.0066943799901413165;
const SCALE_MARGIN = 1 + 1e-5;
const KERNEL_MIN_STEP = 1e-6;

/** Ground metres per Web Mercator metre east and north at a Mercator northing. */
function groundScale(y: number): [number, number] {
  const sin = Math.tanh(y / WGS84_A);
  const cos = 1 / Math.cosh(y / WGS84_A);
  const w2 = 1 - WGS84_E2 * sin * sin;
  const w = Math.sqrt(w2);
  return [cos / w, ((1 - WGS84_E2) * cos) / (w2 * w)];
}

interface Candidates {
  readonly index: number[];
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly z: Float64Array | null;
  readonly m: Float64Array;
}

/**
 * The vertices the kernel builds its shape from: it drops a vertex whose M is not above the last
 * one it kept (`createShape`), so the simplified shape is judged on the same vertices.
 */
function kernelVertices(shape: ShapeRecord): Candidates {
  const index = [0];
  for (let i = 1; i < shape.m.length; i++) {
    const last = index[index.length - 1] as number;
    if ((shape.m[i] as number) - (shape.m[last] as number) > KERNEL_MIN_STEP) index.push(i);
  }
  const pick = (values: readonly number[]) => Float64Array.from(index, (i) => values[i] as number);
  return {
    index,
    x: pick(shape.x),
    y: pick(shape.y),
    z: shape.z ? pick(shape.z) : null,
    m: pick(shape.m),
  };
}

/** The vertices around each stop stay, so a train at a stop is drawn where it was, between the same two points. */
function keepAroundStops(c: Candidates, stops: readonly number[], keep: Uint8Array): void {
  const last = c.m.length - 1;
  let i = 0;
  for (const stop of stops) {
    while (i < last && (c.m[i + 1] as number) <= stop) i++;
    keep[i] = 1;
    if (i < last && (c.m[i] as number) < stop) keep[i + 1] = 1;
  }
}

/**
 * The vertex of (a, b) that lies furthest from where the segment a to b puts its arc length, as
 * a share of the limits (above 1: over a limit), and whether the segment must be split.
 */
function worstBetween(c: Candidates, a: number, b: number, limits: SimplifyLimits) {
  const ax = c.x[a] as number;
  const ay = c.y[a] as number;
  const am = c.m[a] as number;
  const dx = (c.x[b] as number) - ax;
  const dy = (c.y[b] as number) - ay;
  const dm = (c.m[b] as number) - am;
  const nearer = Math.abs(ay) < Math.abs(ay + dy) ? ay : ay + dy;
  const [east, north] = groundScale(nearer);
  const az = c.z ? (c.z[a] as number) : 0;
  const dz = c.z ? (c.z[b] as number) - az : 0;
  let worst = -1;
  let share = -1;
  for (let i = a + 1; i < b; i++) {
    const f = ((c.m[i] as number) - am) / dm;
    const offEast = ((c.x[i] as number) - (ax + f * dx)) * east * SCALE_MARGIN;
    const offNorth = ((c.y[i] as number) - (ay + f * dy)) * north * SCALE_MARGIN;
    let here = Math.hypot(offEast, offNorth) / limits.tolerance;
    if (c.z) {
      const offHeight = Math.abs((c.z[i] as number) - (az + f * dz)) / limits.heightTolerance;
      if (offHeight > here) here = offHeight;
    }
    if (here > share) {
      share = here;
      worst = i;
    }
  }
  const chord = Math.hypot(dx * east, dy * north);
  const split = share > 1 || chord < limits.minChordShare * dm;
  return { split, at: share > 0 ? worst : (a + b) >> 1 };
}

function keepWithin(c: Candidates, keep: Uint8Array, limits: SimplifyLimits): void {
  const stack: number[] = [];
  let from = 0;
  for (let i = 1; i < keep.length; i++) {
    if (!keep[i]) continue;
    if (i > from + 1) stack.push(from, i);
    from = i;
  }
  while (stack.length > 0) {
    const b = stack.pop() as number;
    const a = stack.pop() as number;
    const { split, at } = worstBetween(c, a, b, limits);
    if (!split) continue;
    keep[at] = 1;
    if (at > a + 1) stack.push(a, at);
    if (b > at + 1) stack.push(at, b);
  }
}

/**
 * The shape with fewer vertices, each kept one with its own x, y, z and M: a point at arc length
 * s then lies on the chord between the kept vertices around s, at the share of their M, so every
 * arc length (stops, tunnels, the length, a train's position along the track) keeps its value
 * and only the place it is drawn at moves, by at most the limits. The first and last vertex and
 * the vertices around every stop stay. Returns the shape itself when no vertex can go, else a
 * shape marked `simplified`.
 *
 * Why the limits hold at every arc length and not only at the vertices: between two kept
 * vertices the simplified point is linear in s and the original point is linear in s between its
 * own vertices, so their difference is piecewise linear with its bends at the original vertices
 * and its length is largest at one of them; those are the points measured. The distance is taken
 * with the ground scale of the kept end nearer the equator, the largest on the segment, times a
 * margin of 1e-5 for original vertices that bulge beyond it.
 */
export function simplifyShape(shape: ShapeRecord, limits: SimplifyLimits): ShapeRecord {
  if (!(limits.tolerance > 0 && limits.heightTolerance > 0)) {
    throw new RangeError("simplify limits must be above 0");
  }
  const c = kernelVertices(shape);
  const n = c.index.length;
  if (n < 3) return shape;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  keepAroundStops(c, shape.stops, keep);
  keepWithin(c, keep, limits);
  const kept: number[] = [];
  for (let k = 0; k < n; k++) if (keep[k]) kept.push(c.index[k] as number);
  const end = shape.x.length - 1;
  if (kept[kept.length - 1] !== end) kept.push(end);
  if (kept.length === shape.x.length) return shape;
  const pick = (values: readonly number[]) => kept.map((i) => values[i] as number);
  return {
    ...shape,
    x: pick(shape.x),
    y: pick(shape.y),
    z: shape.z ? pick(shape.z) : null,
    m: pick(shape.m),
    simplified: true,
  };
}

const OFF = /^(?:0|false|off|no)$/i;

/**
 * The limits pack sets are simplified to: 5 m on the ground and 2 m in height unless
 * `LIVE_PACK_SET_TOLERANCE_M` names another ground distance (0.5 to 50 m), and null (full
 * shapes) when it is 0, false, off or no. A value that is no such number counts as not set.
 */
export function packSetLimits(
  env: Record<string, string | undefined> = process.env,
): SimplifyLimits | null {
  const value = (env.LIVE_PACK_SET_TOLERANCE_M ?? "").trim();
  if (OFF.test(value)) return null;
  const metres = Number.parseFloat(value);
  const tolerance = metres >= 0.5 && metres <= 50 ? metres : PACK_SET_LIMITS.tolerance;
  return { ...PACK_SET_LIMITS, tolerance };
}
