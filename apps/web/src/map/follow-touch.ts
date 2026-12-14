/** Fingers that have twisted this far turn the view; a smaller twist comes with any pinch. */
const TWIST_START_DEG = 6;
/** Fingers that have moved this far apart or together change the distance. */
const SPREAD_START_PX = 6;
/** Both fingers this far up or down, without spreading or twisting, tilt the view. */
const TILT_START_PX = 8;
const TILT_MAX_TWIST_DEG = 4;
const TILT_DEG_PER_PX = 0.3;

export interface TouchPoint {
  readonly x: number;
  readonly y: number;
}

/** What two fingers steer: the camera of Follow. */
export interface TwoFingerSink {
  turnBy(degrees: number, fast: boolean): unknown;
  tiltBy(degrees: number): unknown;
  zoomBy(delta: number): unknown;
}

interface Hold {
  readonly a: TouchPoint;
  readonly b: TouchPoint;
  readonly apart: number;
  readonly angle: number;
}

function hold(a: TouchPoint, b: TouchPoint): Hold {
  return {
    a,
    b,
    apart: Math.hypot(b.x - a.x, b.y - a.y),
    angle: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI,
  };
}

function shortest(from: number, to: number): number {
  return ((((to - from + 180) % 360) + 360) % 360) - 180;
}

/**
 * Two fingers on a followed train: a pinch changes the distance around the train, a twist turns the scene with the
 * fingers, and both fingers moving up or down together tilt the view. Each starts after a small dead band, so
 * resting fingers move nothing, and a tilt, once begun, stays a tilt until the fingers lift.
 */
export class TwoFingerSteer {
  private readonly sink: TwoFingerSink;
  private first: Hold | undefined;
  private last: Hold | undefined;
  private twisted = 0;
  private mode: "undecided" | "tilt" | "free" = "undecided";
  private spreading = false;
  private twisting = false;

  constructor(sink: TwoFingerSink) {
    this.sink = sink;
  }

  get active(): boolean {
    return this.last !== undefined;
  }

  begin(a: TouchPoint, b: TouchPoint): void {
    this.first = hold(a, b);
    this.last = this.first;
    this.twisted = 0;
    this.mode = "undecided";
    this.spreading = false;
    this.twisting = false;
  }

  move(a: TouchPoint, b: TouchPoint): void {
    const first = this.first;
    const before = this.last;
    if (!(first && before)) return;
    const now = hold(a, b);
    const turned = shortest(before.angle, now.angle);
    this.twisted += turned;
    this.last = now;
    if (this.mode === "undecided") this.decide(first, now);
    if (this.mode === "tilt") {
      const lifted = (before.a.y + before.b.y - now.a.y - now.b.y) / 2;
      if (lifted !== 0) this.sink.tiltBy(TILT_DEG_PER_PX * lifted);
      return;
    }
    this.pinch(first, before, now);
    this.twist(turned);
  }

  end(): void {
    this.first = undefined;
    this.last = undefined;
  }

  private decide(first: Hold, now: Hold): void {
    const liftA = first.a.y - now.a.y;
    const liftB = first.b.y - now.b.y;
    const together = Math.sign(liftA) === Math.sign(liftB);
    const far = Math.min(Math.abs(liftA), Math.abs(liftB)) >= TILT_START_PX;
    const steady =
      Math.abs(now.apart - first.apart) < SPREAD_START_PX &&
      Math.abs(this.twisted) < TILT_MAX_TWIST_DEG;
    if (together && far && steady) this.mode = "tilt";
    else if (!steady) this.mode = "free";
  }

  private pinch(first: Hold, before: Hold, now: Hold): void {
    if (!this.spreading) {
      this.spreading = Math.abs(now.apart - first.apart) >= SPREAD_START_PX;
      return;
    }
    if (before.apart > 0 && now.apart > 0 && now.apart !== before.apart) {
      this.sink.zoomBy(Math.log2(now.apart / before.apart));
    }
  }

  private twist(turned: number): void {
    if (!this.twisting) {
      this.twisting = Math.abs(this.twisted) >= TWIST_START_DEG;
      return;
    }
    if (turned !== 0) this.sink.turnBy(-turned, true);
  }
}
