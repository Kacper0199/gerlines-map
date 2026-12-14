import { RECORD_DOUBLES, RECORD_FLOATS, type Shape, segmentIn } from "./shape.ts";

const Z = 6;
const INTEGRALS = new WeakMap<Shape, Float64Array>();

/**
 * The area under the baked height profile of a shape from its start to every vertex (metres
 * squared, the height taken as linear between two vertices). Computed once for a shape and kept
 * while the shape lives.
 */
export function heightIntegral(shape: Shape): Float64Array {
  const known = INTEGRALS.get(shape);
  if (known) return known;
  const { records, attributes, vertexCount } = shape;
  const integral = new Float64Array(vertexCount);
  for (let i = 1; i < vertexCount; i++) {
    const run =
      (records[i * RECORD_DOUBLES] as number) - (records[(i - 1) * RECORD_DOUBLES] as number);
    const sum =
      (attributes[i * RECORD_FLOATS + Z] as number) +
      (attributes[(i - 1) * RECORD_FLOATS + Z] as number);
    integral[i] = (integral[i - 1] as number) + (sum / 2) * run;
  }
  INTEGRALS.set(shape, integral);
  return integral;
}

/** A window that spans more segments than this takes their area from the integral instead of adding them up. */
const WALK_SEGMENTS = 16;

function heightIn(records: Float64Array, attributes: Float32Array, i: number, s: number): number {
  const s0 = records[i * RECORD_DOUBLES] as number;
  const s1 = records[(i + 1) * RECORD_DOUBLES] as number;
  const z0 = attributes[i * RECORD_FLOATS + Z] as number;
  const z1 = attributes[(i + 1) * RECORD_FLOATS + Z] as number;
  return z0 + ((s - s0) / (s1 - s0)) * (z1 - z0);
}

/**
 * meanHeight on the views of a shape and its `heightIntegral`, for callers that keep them in their
 * own layout. `hint` is the segment that holds s, as `sampleShape` returns it.
 */
export function meanHeightArrays(
  records: Float64Array,
  attributes: Float32Array,
  integral: Float64Array,
  count: number,
  length: number,
  s: number,
  window: number,
  hint: number,
): number {
  const at = Math.min(Math.max(s, 0), length);
  const half = Math.min(window / 2, at, length - at);
  if (!(half > 0)) return heightIn(records, attributes, segmentIn(records, count, at, hint), at);
  const from = at - half;
  const to = at + half;
  const first = segmentIn(records, count, from, hint);
  const last = segmentIn(records, count, to, first);
  const zFrom = heightIn(records, attributes, first, from);
  const zTo = heightIn(records, attributes, last, to);
  if (first === last) return (zFrom + zTo) / 2;
  const entry = first + 1;
  let area =
    ((zFrom + (attributes[entry * RECORD_FLOATS + Z] as number)) / 2) *
    ((records[entry * RECORD_DOUBLES] as number) - from);
  if (last - entry > WALK_SEGMENTS) {
    area += (integral[last] as number) - (integral[entry] as number);
  } else {
    for (let i = entry; i < last; i++) {
      area +=
        (((attributes[i * RECORD_FLOATS + Z] as number) +
          (attributes[(i + 1) * RECORD_FLOATS + Z] as number)) /
          2) *
        ((records[(i + 1) * RECORD_DOUBLES] as number) - (records[i * RECORD_DOUBLES] as number));
    }
  }
  area +=
    (((attributes[last * RECORD_FLOATS + Z] as number) + zTo) / 2) *
    (to - (records[last * RECORD_DOUBLES] as number));
  return area / (2 * half);
}

/**
 * The height a train is drawn at on a shape: the mean of the baked height over `window` metres of
 * track centred on arc length s. The bake reads a terrain model at every vertex, so the height
 * between two vertices is a straight line and its grade changes at once at a vertex, by more than
 * a railway's does where the model steps (a cutting, an embankment, a portal). The mean has no
 * such kink: away from the ends its grade is the rise across the window divided by the window, so
 * it changes by at most twice the steepest baked grade per window length, a step of any height
 * becomes a ramp over the window, a track of one grade keeps its heights exactly and one that only
 * climbs keeps climbing. It is a function of the place alone, so every train, car and line drawn
 * from it agrees and nothing lags behind a running train. Within half a window of an end the
 * window shrinks to reach neither end, so the first and the last point keep their baked height.
 * A window of 0 gives the baked height; s outside the shape is taken at the nearer end.
 */
export function meanHeight(shape: Shape, s: number, window: number, hint = 0): number {
  return meanHeightArrays(
    shape.records,
    shape.attributes,
    heightIntegral(shape),
    shape.vertexCount,
    shape.length,
    s,
    window,
    hint,
  );
}
