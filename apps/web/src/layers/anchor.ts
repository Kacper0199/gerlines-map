export type AnchorSide = "right" | "left" | "below" | "above";

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface ScreenPoint {
  readonly x: number;
  readonly y: number;
}

export interface AnchorPlace {
  /** Where the card stands as seen from the point. */
  readonly side: AnchorSide;
  readonly left: number;
  readonly top: number;
  /** How far along the card's edge that faces the point its tail sits, from the top or the left of the card. */
  readonly tail: number;
}

/** From the point to the card's edge: the pin, a breath of map and the tail. */
export const ANCHOR_GAP = 16;
const MARGIN = 12;
/** The tail keeps clear of the card's rounded corners. */
const CORNER = 28;
/** A card beside its point hangs mostly below it, so the tail sits near the heading. */
const TAIL_FROM_TOP = 40;

const ORDER: readonly AnchorSide[] = ["right", "left", "below", "above"];

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), Math.max(low, high));
}

function fits(side: AnchorSide, point: ScreenPoint, card: Size, viewport: Size): boolean {
  if (side === "right") return point.x + ANCHOR_GAP + card.width + MARGIN <= viewport.width;
  if (side === "left") return point.x - ANCHOR_GAP - card.width >= MARGIN;
  if (side === "below") return point.y + ANCHOR_GAP + card.height + MARGIN <= viewport.height;
  return point.y - ANCHOR_GAP - card.height >= MARGIN;
}

function placed(side: AnchorSide, point: ScreenPoint, card: Size, viewport: Size): AnchorPlace {
  if (side === "right" || side === "left") {
    const wanted = side === "right" ? point.x + ANCHOR_GAP : point.x - ANCHOR_GAP - card.width;
    const left = clamp(wanted, MARGIN, viewport.width - card.width - MARGIN);
    const top = clamp(point.y - TAIL_FROM_TOP, MARGIN, viewport.height - card.height - MARGIN);
    return { side, left, top, tail: clamp(point.y - top, CORNER, card.height - CORNER) };
  }
  const wanted = side === "below" ? point.y + ANCHOR_GAP : point.y - ANCHOR_GAP - card.height;
  const top = clamp(wanted, MARGIN, viewport.height - card.height - MARGIN);
  const left = clamp(point.x - card.width / 2, MARGIN, viewport.width - card.width - MARGIN);
  return { side, left, top, tail: clamp(point.x - left, CORNER, card.width - CORNER) };
}

/** What the shell keeps for itself at each edge of the window: the side panel, the time dock. */
export interface Insets {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const NO_INSETS: Insets = { left: 0, top: 0, right: 0, bottom: 0 };

/**
 * The card beside its point on the map, kept inside the window: to the right where it fits, then to the left, below
 * and above. A card that already stands on a side stays there while that side still fits, so it does not jump from
 * side to side while the map moves. Where no side fits it takes the wider of right and left and is held inside. With
 * `kept` the card stays inside what the shell leaves free, so the side panel and the time dock never cover it.
 */
export function anchorPlace(
  point: ScreenPoint,
  card: Size,
  viewport: Size,
  held?: AnchorSide,
  kept: Insets = NO_INSETS,
): AnchorPlace {
  const free = {
    width: viewport.width - kept.left - kept.right,
    height: viewport.height - kept.top - kept.bottom,
  };
  const within = { x: point.x - kept.left, y: point.y - kept.top };
  const order = held ? [held, ...ORDER.filter((side) => side !== held)] : ORDER;
  const side =
    order.find((candidate) => fits(candidate, within, card, free)) ??
    (free.width - within.x >= within.x ? "right" : "left");
  const place = placed(side, within, card, free);
  return { ...place, left: place.left + kept.left, top: place.top + kept.top };
}

/** Whether the point is inside the window, where a card can point at it. */
export function anchorInView(point: ScreenPoint, viewport: Size): boolean {
  return point.x >= 0 && point.y >= 0 && point.x <= viewport.width && point.y <= viewport.height;
}
