import type { CameraOwner } from "./camera-owner.ts";
import { type FrameView, freeRect, type ScreenPoint } from "./follow-framing.ts";

/** A selected train counts as zoomed in on from this zoom: its cars load, and at speed it leaves the screen in seconds. */
export const AUTO_FOLLOW_ZOOM = 15.5;
/** A Follow that started by itself ends when the reader zooms out below this, so one wheel notch cannot flap it. */
export const AUTO_FOLLOW_OFF_ZOOM = 14;
/** A map at rest has to stand ready this long before it starts to travel; the wheel starts it without a wait. */
export const AUTO_DWELL_MS = 120;
/** The train has to be in this middle share of the free map area on both axes. */
export const KEEP_FRACTION = 0.9;
/** Wheel events closer together than this are one run towards one zoom. */
const WHEEL_RUN_MS = 600;
/** A wheel that begins this close to the head of the train zooms in on the train. */
const ON_TRAIN_PX = 96;
const WHEEL_PIXELS_PER_LINE = 40;
const WHEEL_RATE = 1 / 450;
const PINCH_RATE = 1 / 100;

type View = Pick<FrameView, "width" | "height" | "padding">;

/** Whether a point lies in the middle part of the free map area. */
export function inKeepRegion(point: ScreenPoint, view: View, fraction = KEEP_FRACTION): boolean {
  const free = freeRect(view);
  const x = ((1 - fraction) / 2) * (free.right - free.left);
  const y = ((1 - fraction) / 2) * (free.bottom - free.top);
  return (
    point.x >= free.left + x &&
    point.x <= free.right - x &&
    point.y >= free.top + y &&
    point.y <= free.bottom - y
  );
}

/** What has to hold before the map is even looked at; all of it is known without measuring the page. */
export interface AutoFollowGate {
  /** The reader's switch: the map stays with a selected train. */
  readonly enabled: boolean;
  readonly reducedMotion: boolean;
  readonly following: boolean;
  /** The reader ended Follow of this train themselves: the map is theirs until the next selection. */
  readonly suppressed: boolean;
  readonly owner: CameraOwner;
  /** The selection has not been flown to yet. */
  readonly flightPending: boolean;
  readonly pointerDown: boolean;
}

export function autoFollowOpen(gate: AutoFollowGate): boolean {
  return (
    gate.enabled &&
    !gate.reducedMotion &&
    !gate.following &&
    !gate.suppressed &&
    gate.owner === "selection" &&
    !gate.flightPending &&
    !gate.pointerDown
  );
}

export interface AutoFollowState extends AutoFollowGate {
  readonly moving: boolean;
  readonly zoom: number;
  /** Where the head of the selected train lies on screen; null when it is not drawn. */
  readonly head: ScreenPoint | null;
  readonly view: View;
}

/**
 * Whether a map at rest should start to travel with the selected train: the reader zoomed in on it, it is on the
 * free map area, and nothing else moves or holds the map. Without it a train at zoom 17 leaves the screen within
 * seconds.
 */
export function autoFollowReady(state: AutoFollowState): boolean {
  return (
    autoFollowOpen(state) &&
    !state.moving &&
    state.zoom >= AUTO_FOLLOW_ZOOM &&
    state.head !== null &&
    inKeepRegion(state.head, state.view)
  );
}

/** Where a point on screen lies once the map has zoomed in by `by` levels around the point `around`. */
export function headAfterZoom(head: ScreenPoint, around: ScreenPoint, by: number): ScreenPoint {
  const scale = 2 ** by;
  return { x: around.x + (head.x - around.x) * scale, y: around.y + (head.y - around.y) * scale };
}

export interface WheelFollowState extends AutoFollowGate {
  /** The zoom the map has now, on its way to `aim`. */
  readonly zoom: number;
  /** The zoom the run of the wheel is heading for. */
  readonly aim: number;
  readonly head: ScreenPoint | null;
  /** The pointer: the map zooms around it. */
  readonly around: ScreenPoint;
  /** This run of the wheel began with the pointer on the train. */
  readonly beganOnTrain: boolean;
  readonly view: View;
}

/** Whether the pointer is on the train: close to its head, null when it is not drawn. */
export function onTrain(head: ScreenPoint | null, pointer: ScreenPoint): boolean {
  return head !== null && Math.hypot(head.x - pointer.x, head.y - pointer.y) <= ON_TRAIN_PX;
}

/**
 * Whether a wheel that zooms in should start the map travelling at once: it aims at a close zoom, and either it
 * began on the train, which is still on screen, or the train will still be on screen at that zoom. A fast train
 * runs away from the pointer and leaves the screen while the map eases in, so waiting for the map to rest comes
 * too late. A wheel that zooms in on another place leaves the map alone.
 */
export function wheelFollowReady(state: WheelFollowState): boolean {
  if (!autoFollowOpen(state) || state.aim < AUTO_FOLLOW_ZOOM || state.head === null) return false;
  if (state.beganOnTrain) return inKeepRegion(state.head, state.view);
  const there = headAfterZoom(state.head, state.around, Math.max(0, state.aim - state.zoom));
  return inKeepRegion(there, state.view);
}

/** The zoom change the map makes of one wheel event: a notch, lines, or a trackpad pinch (which arrives with ctrlKey). */
export function mapWheelZoom(event: {
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
}): number {
  const pixels = event.deltaMode === 1 ? event.deltaY * WHEEL_PIXELS_PER_LINE : event.deltaY;
  if (pixels === 0) return 0;
  const rate = event.ctrlKey ? PINCH_RATE : WHEEL_RATE;
  const levels = Math.log2(2 / (1 + Math.exp(-Math.abs(pixels) * rate)));
  return pixels < 0 ? levels : -levels;
}

/**
 * The zoom a run of wheel events is heading for. The map eases behind its wheel, so its own zoom says where it is
 * and not where the reader sent it.
 */
export class WheelAim {
  private zoom = 0;
  private at = Number.NEGATIVE_INFINITY;
  private inward = true;
  private first = true;

  /** The event taken last began a new run: after a pause, or with the wheel turned the other way. */
  get began(): boolean {
    return this.first;
  }

  /** Takes one wheel event of `step` levels at time `now` and gives the zoom aimed at, at most `max`. */
  add(now: number, mapZoom: number, step: number, max: number): number {
    const inward = step > 0;
    const running = now - this.at < WHEEL_RUN_MS && inward === this.inward;
    this.first = !running;
    const from = running && inward ? Math.max(this.zoom, mapZoom) : mapZoom;
    this.zoom = Math.min(max, from + step);
    this.at = now;
    this.inward = inward;
    return this.zoom;
  }
}

/** Asks for Follow once the map has been ready without a break for `AUTO_DWELL_MS`. */
export class AutoFollowWatch {
  private since: number | null = null;
  private asked = false;

  check(ready: boolean, now: number): boolean {
    if (!ready) {
      this.since = null;
      this.asked = false;
      return false;
    }
    if (this.since === null) this.since = now;
    if (this.asked || now - this.since < AUTO_DWELL_MS) return false;
    this.asked = true;
    return true;
  }
}

/** From this zoom a selected train is kept on the map; further out it takes minutes to cross the screen. */
export const KEEP_MIN_ZOOM = 13;
/** The train is kept in this middle share of the free map on both axes. */
export const KEEP_FRAME_FRACTION = 0.8;
/** A train this far past the edge of the free map is no longer one that is leaving: the reader went elsewhere. */
const KEEP_REACH_PX = 40;
/** The share of the gap the pan closes each second, and the fastest it goes. */
const KEEP_RATE = 3;
const KEEP_MAX_PX_S = 300;

export interface KeepState extends AutoFollowGate {
  readonly moving: boolean;
  readonly zoom: number;
  readonly head: ScreenPoint | null;
  /** The reader's last zoom began on the train (the wheel on it, two fingers around it) and nothing moved the map since. */
  readonly zoomedOnTrain: boolean;
  readonly view: View;
}

function past(value: number, low: number, high: number): number {
  return value < low ? value - low : value > high ? value - high : 0;
}

/**
 * How far the selected train has run out of the middle of the free map, in pixels on each axis, where the map
 * should bring it back by a slow pan; null where it is inside, and wherever the map is the reader's: a pointer
 * down, a map in motion, Follow on, the switch off, the map dragged since the selection, or the train already off
 * the map. Between zoom 13 and the zoom where Follow starts by itself, this alone keeps a selected train on screen.
 * A train that ran off while the reader zoomed in on it is fetched back from up to a screen away: the map cannot
 * pan under a zoom, and a fast train leaves a phone's free map within the zoom.
 */
export function keepShift(state: KeepState): ScreenPoint | null {
  if (!autoFollowOpen(state) || state.moving || state.zoom < KEEP_MIN_ZOOM) return null;
  const { head } = state;
  if (head === null) return null;
  const free = freeRect(state.view);
  const reachX = state.zoomedOnTrain ? state.view.width : KEEP_REACH_PX;
  const reachY = state.zoomedOnTrain ? state.view.height : KEEP_REACH_PX;
  const reach =
    head.x >= free.left - reachX &&
    head.x <= free.right + reachX &&
    head.y >= free.top - reachY &&
    head.y <= free.bottom + reachY;
  if (!reach) return null;
  const x = ((1 - KEEP_FRAME_FRACTION) / 2) * (free.right - free.left);
  const y = ((1 - KEEP_FRAME_FRACTION) / 2) * (free.bottom - free.top);
  const shift = {
    x: past(head.x, free.left + x, free.right - x),
    y: past(head.y, free.top + y, free.bottom - y),
  };
  return shift.x === 0 && shift.y === 0 ? null : shift;
}

/** The pan of one frame of `dt` seconds towards a gap of `shift` pixels: a share of the gap, capped in speed. */
export function keepPan(shift: ScreenPoint, dt: number): ScreenPoint {
  const gap = Math.hypot(shift.x, shift.y);
  if (!(gap > 0 && dt > 0)) return { x: 0, y: 0 };
  const step = Math.min(gap * (1 - Math.exp(-KEEP_RATE * dt)), KEEP_MAX_PX_S * dt);
  return { x: (shift.x / gap) * step, y: (shift.y / gap) * step };
}
