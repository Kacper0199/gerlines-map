/** Degrees the view turns for a pixel the pointer moves sideways, and tilts for a pixel it moves up. */
const TURN_DEG_PER_PX = 0.5;
const TILT_DEG_PER_PX = 0.3;
/** The glide after a turn takes the pointer's speed over this last stretch of the gesture. */
const RELEASE_WINDOW_MS = 80;
/** A pointer that travelled this far made a drag: the click that ends it selects nothing. */
const DRAG_MIN_PX = 4;
const WHEEL_TURN_DEG_PER_PX = 0.25;
const WHEEL_TURN_MAX_DEG = 12;
/** A wheel that reports lines (Firefox) or pages instead of pixels: what one of each stands for. */
const WHEEL_PX_PER_LINE = 40;
const WHEEL_PX_PER_PAGE = 800;

export interface PointerSample {
  readonly x: number;
  readonly y: number;
  /** Milliseconds on any clock that runs on. */
  readonly t: number;
}

/** What a turn gesture steers: the camera of Follow. */
export interface OrbitSink {
  /** An armed press became a drag: what has to be on before the view can turn starts here; false calls the drag off. */
  begin?(): boolean;
  turnBy(degrees: number, fast: boolean): unknown;
  tiltBy(degrees: number): unknown;
  turnRelease(degreesPerSecond: number): unknown;
}

/** Whether a mouse press turns the view instead of panning the map: the right button, or the left with Command or Ctrl. */
export function isOrbitPress(event: {
  readonly button: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
}): boolean {
  return event.button === 2 || (event.button === 0 && (event.ctrlKey || event.metaKey));
}

/**
 * Whether such a press turns the view around the train: while Follow is on, and with the selected train in view,
 * where the press starts Follow. Never under reduced motion, where Follow stays north up.
 */
export function orbitTakes(
  event: { readonly button: number; readonly ctrlKey: boolean; readonly metaKey: boolean },
  state: {
    readonly following: boolean;
    readonly reducedMotion: boolean;
    readonly selectedInView: boolean;
  },
): boolean {
  if (state.reducedMotion || !isOrbitPress(event)) return false;
  return state.following || state.selectedInView;
}

/**
 * Whether a press that the orbit around a train does not take turns the map itself: the main button with Command
 * or Ctrl, whatever the tilt, while no train is followed. The right button keeps the browser's menu.
 */
export function mapTurnTakes(
  event: { readonly button: number; readonly ctrlKey: boolean; readonly metaKey: boolean },
  state: { readonly following: boolean },
): boolean {
  return !state.following && event.button === 0 && (event.ctrlKey || event.metaKey);
}

/** The turn of one wheel event with Shift held; macOS reports such a wheel on the horizontal axis. */
export function shiftWheelTurn(event: {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaMode: number;
}): number {
  const unit =
    event.deltaMode === 1 ? WHEEL_PX_PER_LINE : event.deltaMode === 2 ? WHEEL_PX_PER_PAGE : 1;
  const turn = WHEEL_TURN_DEG_PER_PX * unit * (event.deltaX || event.deltaY);
  return Math.max(-WHEEL_TURN_MAX_DEG, Math.min(WHEEL_TURN_MAX_DEG, turn)) + 0;
}

/**
 * A drag that turns and tilts the view around the followed train. It goes with the pointer: to the right the near
 * side of the scene goes right, upwards the view tilts down towards the horizon. Let go in motion, the turn glides on.
 */
export class OrbitDrag {
  private readonly sink: OrbitSink;
  private last: PointerSample | undefined;
  private armed: PointerSample | undefined;
  private trail: PointerSample[] = [];
  private travelled = 0;

  constructor(sink: OrbitSink) {
    this.sink = sink;
  }

  get active(): boolean {
    return this.last !== undefined;
  }

  /** A press was armed and has not travelled far enough to be a drag yet. */
  get waiting(): boolean {
    return this.armed !== undefined;
  }

  press(sample: PointerSample): void {
    this.armed = undefined;
    this.last = sample;
    this.trail = [sample];
    this.travelled = 0;
  }

  /**
   * A press that turns the view only once it has become a drag, where turning needs something started first: a
   * press that is let go where it was starts nothing.
   */
  arm(sample: PointerSample): void {
    this.cancel();
    this.armed = sample;
  }

  /** Whether an armed press has become a drag that may turn the view. */
  private begins(armed: PointerSample, sample: PointerSample): boolean {
    if (Math.hypot(sample.x - armed.x, sample.y - armed.y) < DRAG_MIN_PX) return false;
    if (this.sink.begin?.() === false) {
      this.cancel();
      return false;
    }
    this.press(armed);
    return true;
  }

  move(sample: PointerSample): void {
    if (this.armed && !this.begins(this.armed, sample)) return;
    const last = this.last;
    if (!last) return;
    const dx = sample.x - last.x;
    const dy = sample.y - last.y;
    this.last = sample;
    this.travelled += Math.hypot(dx, dy);
    this.trail.push(sample);
    while (
      this.trail.length > 2 &&
      sample.t - (this.trail[1] as PointerSample).t > RELEASE_WINDOW_MS
    ) {
      this.trail.shift();
    }
    if (dx !== 0) this.sink.turnBy(TURN_DEG_PER_PX * dx, true);
    if (dy !== 0) this.sink.tiltBy(-TILT_DEG_PER_PX * dy);
  }

  /** The pointer was let go; `moved` says whether it made a drag. */
  release(sample: PointerSample): { readonly moved: boolean } {
    if (!this.last) {
      this.cancel();
      return { moved: false };
    }
    this.move(sample);
    const from = this.trail.find((entry) => sample.t - entry.t <= RELEASE_WINDOW_MS);
    const span = from ? sample.t - from.t : 0;
    const speed = from && span > 0 ? ((sample.x - from.x) / span) * 1000 * TURN_DEG_PER_PX : 0;
    this.sink.turnRelease(speed);
    const moved = this.travelled >= DRAG_MIN_PX;
    this.cancel();
    return { moved };
  }

  cancel(): void {
    this.armed = undefined;
    this.last = undefined;
    this.trail = [];
    this.travelled = 0;
  }
}
