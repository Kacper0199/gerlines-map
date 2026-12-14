import { buildMotionPlan, type MotionPlan, type PlanStop } from "./plan.ts";
import { CATEGORY_DYNAMICS, type TrainDynamics } from "./profile.ts";
import { createShapeSample, type Shape, sampleShape } from "./shape.ts";

/** The trip categories of a live frame (packages/live-frame FORMAT.md, category codes 0 to 8). */
export const FRAME_CATEGORIES = [
  "unknown",
  "hsr",
  "ld",
  "night",
  "rfast",
  "reg",
  "sbahn",
  "urban",
  "bus",
] as const;
export type FrameCategory = (typeof FRAME_CATEGORIES)[number];

/**
 * Display dynamics per frame category, the same on the server (hold rule) and in the client worker
 * (WP-3.3): the kernel's category dynamics, regional ones for categories the kernel lacks. The
 * foreign flag does not change dynamics (a foreign ICE is still high speed).
 */
export function dynamicsFor(category: FrameCategory): TrainDynamics {
  switch (category) {
    case "hsr":
    case "ld":
    case "night":
    case "rfast":
    case "reg":
    case "sbahn":
      return CATEGORY_DYNAMICS[category];
    default:
      return CATEGORY_DYNAMICS.reg;
  }
}

/** A plan stop as a client reads it from a frame: arc length in metres, times in Unix seconds. */
export interface MotionStop {
  readonly s: number;
  readonly arrival: number;
  readonly departure: number;
  readonly cancelled: boolean;
}

/** Arc (m) on each side of a point over which the way in and the way out of the track are taken. */
export const REVERSAL_REACH_M = 25;
/** A way out turned more than this (degrees) from the way in is a reversal: no train runs through it. */
export const REVERSAL_DEGREES = 150;
const REVERSAL_COS = Math.cos((REVERSAL_DEGREES * Math.PI) / 180);

const before = createShapeSample();
const at = createShapeSample();
const after = createShapeSample();

/**
 * Whether the track reverses at arc length s: the chord over the REVERSAL_REACH_M after s turns
 * more than REVERSAL_DEGREES from the chord over the REVERSAL_REACH_M before it, which holds for a
 * turning point up to half that reach away. Never at the ends of the shape.
 */
export function reversesAt(shape: Shape, s: number): boolean {
  if (!(s - REVERSAL_REACH_M >= 0 && s + REVERSAL_REACH_M <= shape.length)) return false;
  const hint = sampleShape(shape, s - REVERSAL_REACH_M, before);
  sampleShape(shape, s, at, hint);
  sampleShape(shape, s + REVERSAL_REACH_M, after, at.segment);
  const inX = at.x - before.x;
  const inY = at.y - before.y;
  const outX = after.x - at.x;
  const outY = after.y - at.y;
  const norm = Math.hypot(inX, inY) * Math.hypot(outX, outY);
  return norm > 0 && (inX * outX + inY * outY) / norm < REVERSAL_COS;
}

/**
 * The motion plan a client builds from a trip of a frame: every stop the train serves (cancelled
 * stops, stop flag bit 2, are left out), arc lengths clamped to the shape. A cancelled stop between
 * served ones where the track reverses (`reversesAt`, given the track) stays in as a halt at its
 * pass time without a dwell, since no train runs through a reversal. Null when fewer than two served
 * stops remain.
 */
export function motionPlanOf(
  stops: readonly MotionStop[],
  category: FrameCategory,
  shapeLength: number,
  track?: Shape,
): MotionPlan | null {
  const first = stops.findIndex((stop) => !stop.cancelled);
  const last = stops.findLastIndex((stop) => !stop.cancelled);
  const served: PlanStop[] = [];
  stops.forEach((stop, i) => {
    if (!stop.cancelled) {
      served.push({ s: stop.s, arrival: stop.arrival, departure: stop.departure });
    } else if (track && i > first && i < last && reversesAt(track, stop.s)) {
      served.push({ s: stop.s, arrival: stop.arrival, departure: stop.arrival });
    }
  });
  if (served.length < 2) return null;
  return buildMotionPlan({ stops: served, dynamics: dynamicsFor(category), shapeLength });
}
