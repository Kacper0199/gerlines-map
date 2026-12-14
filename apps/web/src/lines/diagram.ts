import type { Band } from "./bands.ts";
import type { AxisStop } from "./marey.ts";

/** The widest an end's name is drawn under the strip, and a name between the ends, centred on its stop. */
export const END_NAME_PX = 104;
export const NAME_PX = 84;
const NAME_GAP_PX = 8;
/** How far the pointer may stray beyond a section's edge, or into a gap, before the lit section lets go. */
export const HOVER_SLACK_PX = 6;

/** The line from end to end across the strip of bars. */
export interface AxisScale {
  /** Left edge and width of the plot, right of the scale labels. */
  readonly left: number;
  readonly width: number;
  /** The first stop is on the right, as the map shows the line. */
  readonly mirrored: boolean;
}

export function axisScale(
  frame: { readonly left: number; readonly width: number },
  mirrored = false,
): AxisScale {
  return { left: frame.left, width: Math.max(40, frame.width), mirrored };
}

export function xOf(scale: AxisScale, share: number): number {
  return scale.left + (scale.mirrored ? 1 - share : share) * scale.width;
}

/** The share of the axis under a pixel of the strip, the reverse of `xOf`. */
export function shareAt(scale: AxisScale, px: number): number {
  const across = (px - scale.left) / scale.width;
  return scale.mirrored ? 1 - across : across;
}

/** The left edge and the width of a span of the axis on screen, whichever way the axis runs. */
export function spanPx(
  scale: AxisScale,
  span: readonly [number, number],
): { x: number; width: number } {
  const a = xOf(scale, span[0]);
  const b = xOf(scale, span[1]);
  return { x: Math.min(a, b), width: Math.abs(b - a) };
}

/** Where a section lies on the axis, left edge first; null when one of its stops is not on the axis. */
export function spanOnAxis(
  band: Pick<Band, "fromId" | "toId">,
  stops: readonly AxisStop[],
): readonly [number, number] | null {
  const from = stops.find((stop) => stop.stopPlaceId === band.fromId);
  const to = stops.find((stop) => stop.stopPlaceId === band.toId);
  if (!from || !to || from.x === to.x) return null;
  return from.x < to.x ? [from.x, to.x] : [to.x, from.x];
}

/** The section under a share of the axis; null between sections or outside them. */
export function sectionAt(
  bands: readonly Pick<Band, "index" | "fromId" | "toId">[],
  stops: readonly AxisStop[],
  share: number,
): number | null {
  for (const band of bands) {
    const span = spanOnAxis(band, stops);
    if (span && share >= span[0] && share <= span[1]) return band.index;
  }
  return null;
}

function pxFromSpan(scale: AxisScale, span: readonly [number, number], px: number): number {
  const { x, width } = spanPx(scale, span);
  if (px < x) return x - px;
  return Math.max(0, px - (x + width));
}

/**
 * The section the pointer at `px` lights, given the one lit now. A section under the pointer wins. Off every section,
 * the lit one holds while the pointer stays within `HOVER_SLACK_PX` of it, else the nearest section within that slack
 * takes over, so a quick sweep across a thin gap or a hairline section never drops the highlight for a frame.
 */
export function sectionNear(
  bands: readonly Pick<Band, "index" | "fromId" | "toId">[],
  stops: readonly AxisStop[],
  scale: AxisScale,
  px: number,
  lit: number | null,
): number | null {
  const under = sectionAt(bands, stops, shareAt(scale, px));
  if (under !== null) return under;
  let nearest: { index: number; gap: number } | null = null;
  for (const band of bands) {
    const span = spanOnAxis(band, stops);
    if (!span) continue;
    const gap = pxFromSpan(scale, span, px);
    if (gap > HOVER_SLACK_PX) continue;
    if (band.index === lit) return lit;
    if (nearest === null || gap < nearest.gap) nearest = { index: band.index, gap };
  }
  return nearest?.index ?? null;
}

/** The stops named under the strip: the two ends, so neither is cut short by a name between them. */
export function namedStops(stops: readonly AxisStop[]): AxisStop[] {
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (!first || !last) return [];
  return last === first ? [first] : [first, last];
}

/** The room of an end's name: half the strip less a gap, at least the old fixed width. */
export function endNamePx(widthPx: number): number {
  return Math.max(END_NAME_PX, Math.floor(widthPx / 2 - NAME_GAP_PX));
}
