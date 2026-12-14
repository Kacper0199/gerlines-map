export const DETENTS = ["peek", "half", "full"] as const;
export type Detent = (typeof DETENTS)[number];

export type DetentHeights = Readonly<Record<Detent, number>>;

const HALF_SHARE = 0.56;
const HALF_MIN = 320;
/** How far a release carries on at its speed before the sheet settles, in ms. */
const PROJECTION_MS = 160;
/** A flick faster than this (px per ms) moves at least one detent in its direction. */
const FLICK_SPEED = 0.45;
const RUBBER = 0.3;

/**
 * The three heights of the sheet in px: the peek the view asks for, a little over half the screen, and the screen
 * less the search pill at the top. The peek never exceeds the half and the half never exceeds the full height.
 */
export function detentHeights(
  viewportHeight: number,
  peek: number,
  topInset: number,
  halfShare: number = HALF_SHARE,
): DetentHeights {
  const full = Math.max(0, Math.round(viewportHeight - topInset));
  const half = Math.min(full, Math.max(HALF_MIN, Math.round(viewportHeight * halfShare)));
  return { peek: Math.min(Math.round(peek), half), half, full };
}

/** Beyond the smallest and the largest detent the sheet follows the finger at a third of its travel. */
export function rubberBand(height: number, heights: DetentHeights): number {
  if (height > heights.full) return heights.full + (height - heights.full) * RUBBER;
  if (height < heights.peek) return heights.peek - (heights.peek - height) * RUBBER;
  return height;
}

function nearest(height: number, heights: DetentHeights): Detent {
  let best: Detent = "peek";
  for (const detent of DETENTS) {
    if (Math.abs(heights[detent] - height) < Math.abs(heights[best] - height)) best = detent;
  }
  return best;
}

/**
 * Where a released sheet settles. `velocity` is the speed of the finger in px per ms, positive downwards. The height is
 * carried on at that speed for a moment and the nearest detent wins; a flick moves at least one detent its way from
 * where the drag began.
 */
export function settle(
  height: number,
  velocity: number,
  heights: DetentHeights,
  from: Detent,
): Detent {
  const projected = nearest(height - velocity * PROJECTION_MS, heights);
  if (Math.abs(velocity) < FLICK_SPEED) return projected;
  const start = DETENTS.indexOf(from);
  const landed = DETENTS.indexOf(projected);
  if (velocity < 0 && landed <= start)
    return DETENTS[Math.min(DETENTS.length - 1, start + 1)] ?? from;
  if (velocity > 0 && landed >= start) return DETENTS[Math.max(0, start - 1)] ?? from;
  return projected;
}

export function stepDetent(detent: Detent, up: boolean): Detent {
  const at = DETENTS.indexOf(detent) + (up ? 1 : -1);
  return DETENTS[Math.max(0, Math.min(DETENTS.length - 1, at))] ?? detent;
}

/**
 * Where a control that takes the keyboard focus below the visible edge of the sheet raises it: from the peek to the half,
 * never higher, so what floats above the sheet stays in reach; at the half the content scrolls to the control instead.
 */
export function raiseForFocus(detent: Detent): Detent {
  return detent === "peek" ? "half" : detent;
}

/**
 * Where the sheet goes when the keyboard leaves it forwards from its last control: a sheet at the full height steps
 * down to the half, so the time dock and the map buttons after it in page order can take the focus.
 */
export function lowerForTabOut(detent: Detent): Detent {
  return detent === "full" ? "half" : detent;
}

/** A press on the handle: peek to half, half to full, full back to peek. */
export function nextOnPress(detent: Detent): Detent {
  return detent === "peek" ? "half" : detent === "half" ? "full" : "peek";
}

export interface Sample {
  readonly y: number;
  readonly time: number;
}

/**
 * The speed of the finger over the last 100 ms before it lifted, px per ms, positive downwards. A finger that stood
 * still before the lift has no speed, however fast it moved before.
 */
export function releaseVelocity(samples: readonly Sample[], release?: Sample): number {
  const all = release ? [...samples, release] : samples;
  const last = all.at(-1);
  if (last === undefined) return 0;
  const first = all.find((sample) => last.time - sample.time <= 100) ?? last;
  const elapsed = last.time - first.time;
  return elapsed > 0 ? (last.y - first.y) / elapsed : 0;
}
