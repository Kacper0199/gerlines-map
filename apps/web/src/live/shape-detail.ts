import { type Shape, vertexX, vertexY } from "@gerlines/geo";
import { DECK_MIN_ZOOM, type DeckBox } from "../map/terrain/deck-windows.ts";

/** Ground metres one screen pixel covers at zoom 0 on the equator (512 pixel tiles). */
const EQUATOR_METRES_PER_PIXEL = 40_075_016.686 / 512;
/**
 * A simplified shape gives way to its full one once its tolerance would cover this many pixels:
 * a chevron is then at most that far from the middle of its rail, a tenth of its own length.
 */
export const DETAIL_PIXELS = 1.5;
/**
 * The widest offset in pixels a train may glide over when its full shape replaces the simplified
 * one: about the width of the rail line. Wider, the train takes the shape while faded out.
 */
export const GLIDE_PIXELS = 2;
/** How often the worker looks for simplified shapes around the view. */
export const DETAIL_EVERY_MS = 500;
/**
 * The least time between two looks when the view jumped: a flight moves the view past the last look almost every
 * frame, and a look sorts every train.
 */
export const JUMP_LOOK_MIN_MS = 100;
/** Full shapes asked for in one look, nearest first. */
export const DETAIL_BATCH = 48;
/**
 * The least the view is widened by on each side, in Web Mercator metres: about 1 km of ground in
 * Germany, which a train at 300 km/h needs 12 s for, many times the read of one pack.
 */
const DETAIL_MIN_PAD = 1_600;

/**
 * The zoom from which shapes simplified within `toleranceM` of ground are read in full: where
 * the tolerance reaches DETAIL_PIXELS on screen (13.85 for 5 m at 51 degrees north), and from the
 * zoom the line under the trains is drawn on the relief, when it is, since that line follows
 * the shape's own vertices.
 */
export function detailZoom(toleranceM: number, latDeg: number, relief: boolean): number {
  const groundPerPixel = EQUATOR_METRES_PER_PIXEL * Math.cos((latDeg * Math.PI) / 180);
  const zoom = Math.log2((groundPerPixel * DETAIL_PIXELS) / toleranceM);
  return relief ? Math.min(zoom, DECK_MIN_ZOOM) : zoom;
}

/** Ground metres that GLIDE_PIXELS cover at a zoom and latitude: 6.7 m at zoom 13.85, 0.5 m at 17.6, 0.09 m at 20 (51 degrees north). */
export function glideLimit(zoom: number, latDeg: number): number {
  const groundPerPixel = EQUATOR_METRES_PER_PIXEL * Math.cos((latDeg * Math.PI) / 180);
  return (GLIDE_PIXELS * groundPerPixel) / 2 ** zoom;
}

/**
 * The view with half as much again on each side, at least DETAIL_MIN_PAD: a train that comes
 * into view, also at 300 km/h in a close view, is on its full shape before it does.
 */
export function detailBox(view: DeckBox): DeckBox {
  const pad = Math.max((view.maxX - view.minX) / 2, (view.maxY - view.minY) / 2, DETAIL_MIN_PAD);
  return {
    minX: view.minX - pad,
    minY: view.minY - pad,
    maxX: view.maxX + pad,
    maxY: view.maxY + pad,
  };
}

/** Narrows `span` to the share of a segment that lies within [min, max] on one axis; false when none does. */
function clip(a: number, d: number, min: number, max: number, span: [number, number]): boolean {
  if (d === 0) return a >= min && a <= max;
  const t0 = (min - a) / d;
  const t1 = (max - a) / d;
  span[0] = Math.max(span[0], Math.min(t0, t1));
  span[1] = Math.min(span[1], Math.max(t0, t1));
  return span[0] <= span[1];
}

/**
 * Whether the track of a shape runs through the box, also between two vertices that both lie
 * outside it: a simplified shape crosses a view on one long segment.
 */
export function crossesBox(shape: Shape, box: DeckBox): boolean {
  let ax = vertexX(shape, 0);
  let ay = vertexY(shape, 0);
  const span: [number, number] = [0, 1];
  for (let i = 1; i < shape.vertexCount; i++) {
    const bx = vertexX(shape, i);
    const by = vertexY(shape, i);
    span[0] = 0;
    span[1] = 1;
    if (
      Math.max(ax, bx) >= box.minX &&
      Math.min(ax, bx) <= box.maxX &&
      Math.max(ay, by) >= box.minY &&
      Math.min(ay, by) <= box.maxY &&
      clip(ax, bx - ax, box.minX, box.maxX, span) &&
      clip(ay, by - ay, box.minY, box.maxY, span)
    ) {
      return true;
    }
    ax = bx;
    ay = by;
  }
  return false;
}

/** The longest a train that came into the view on a simplified shape is kept out of sight while its full shape loads. */
export const HOLD_MAX_MS = 1_500;
/** How long a train kept out of sight takes to fade in when it shows without the fleet's own fade. */
export const REVEAL_MS = 250;
/** A zoom change this large between two looks for full shapes makes the next look come at once. */
const LOOK_AGAIN_ZOOM = 0.5;

/** The view a look for full shapes was made at: its zoom and its box. */
export interface LookedView {
  readonly zoom: number;
  readonly box: DeckBox;
}

/**
 * Whether the view moved so far since the last look for full shapes that the next one must not wait: the zoom changed
 * by more than half a level, or the middle of the view left the box of the last look (a jump or a flight).
 */
export function viewJumped(last: LookedView | undefined, now: LookedView): boolean {
  if (!last) return true;
  if (Math.abs(now.zoom - last.zoom) > LOOK_AGAIN_ZOOM) return true;
  const x = (now.box.minX + now.box.maxX) / 2;
  const y = (now.box.minY + now.box.maxY) / 2;
  return x < last.box.minX || x > last.box.maxX || y < last.box.minY || y > last.box.maxY;
}

/** What the hold reads of one train in one frame. */
export interface HoldInput {
  /** The train is drawn inside the view. */
  readonly inView: boolean;
  /** In the view, its simplified shape may draw it further from its rail than the view lets a train glide. */
  readonly offRail: boolean;
  /** The fleet is fading it out to take its full shape while hidden. */
  readonly awaitingShape: boolean;
  /** The fleet draws it below full opacity (its own fade in is under way). */
  readonly fading: boolean;
}

/**
 * Keeps a train out of sight while its simplified shape may draw it off its rail in the view, so it is seen on its
 * full shape with one fade in, not off the rail and then faded out and in. A train that comes into the view so, or
 * meets it in a frame the view jumped (a cut, a Follow that lands), is not drawn at all; one already on screen that a
 * zoom brings close fades out over REVEAL_MS, never in one frame. One whose full shape does not come shows after
 * HOLD_MAX_MS and is not held again while it stays so.
 */
export class OffRailHold {
  private readonly heldSince = new Map<number, number>();
  private readonly fadeOutFrom = new Map<number, number>();
  private readonly revealFrom = new Map<number, number>();
  private readonly shownOffRail = new Set<number>();
  private readonly inView = new Set<number>();

  /** Steps one train at wall time `wall` (ms) and returns the share of its opacity it is drawn with. */
  step(key: number, wall: number, input: HoldInput, jumped = false): number {
    const wasInView = this.inView.has(key);
    if (input.inView) this.inView.add(key);
    else this.inView.delete(key);
    if (!input.offRail) this.shownOffRail.delete(key);
    const since = this.heldSince.get(key);
    if (since !== undefined) return this.whileHeld(key, wall, since, input);
    const shown = this.revealShare(key, wall);
    if (!input.offRail || this.shownOffRail.has(key)) return shown;
    this.heldSince.set(key, wall);
    this.revealFrom.delete(key);
    if (!wasInView || jumped || shown === 0) return 0;
    this.fadeOutFrom.set(key, wall - (1 - shown) * REVEAL_MS);
    return shown;
  }

  /** A held train: out of sight (or fading out) until its full shape is in place or the hold runs out. */
  private whileHeld(key: number, wall: number, since: number, input: HoldInput): number {
    const left = this.fadeShare(key, wall);
    const expired = wall - since >= HOLD_MAX_MS && !input.awaitingShape;
    if ((input.offRail || input.awaitingShape) && !expired) return left;
    this.heldSince.delete(key);
    this.fadeOutFrom.delete(key);
    if (input.offRail) this.shownOffRail.add(key);
    if (input.fading && left === 0) return 1;
    this.revealFrom.set(key, wall - left * REVEAL_MS);
    return left;
  }

  /** The train is gone: nothing of it is kept. */
  forget(key: number): void {
    this.heldSince.delete(key);
    this.fadeOutFrom.delete(key);
    this.revealFrom.delete(key);
    this.shownOffRail.delete(key);
    this.inView.delete(key);
  }

  /** Trains held out of sight, or fading out to be, now. */
  get held(): number {
    return this.heldSince.size;
  }

  private fadeShare(key: number, wall: number): number {
    const from = this.fadeOutFrom.get(key);
    if (from === undefined) return 0;
    const share = 1 - (wall - from) / REVEAL_MS;
    if (share > 0) return Math.min(1, share);
    this.fadeOutFrom.delete(key);
    return 0;
  }

  private revealShare(key: number, wall: number): number {
    const from = this.revealFrom.get(key);
    if (from === undefined) return 1;
    const share = (wall - from) / REVEAL_MS;
    if (share < 1) return Math.max(0, share);
    this.revealFrom.delete(key);
    return 1;
  }
}
