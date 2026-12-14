const DEFAULT_PERIOD_MS = 1000 / 60;
const MIN_PERIOD_MS = 1000 / 360;
const MAX_PERIOD_MS = 500;
/** Frame intervals the pace is read from: a third of a second at 60 Hz. */
const INTERVALS = 21;
/** An interval longer than this is a pause, not a pace: a software renderer still draws a frame a second. */
const MAX_INTERVAL_MS = 1000;
/** Intervals within this band of the median count as the display's own pace; the rest are skipped frames. */
const PACE_LOW = 0.8;
const PACE_HIGH = 1.25;
/** The share of a time stamp's distance from the beat the clock takes up in a frame. */
const PHASE_GAIN = 0.1;
/** A time stamp further from the beat than this share of a period has lost it: the clock starts again there. */
const LOST_SHARE = 0.35;
const MAX_STEPS = 12;

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[sorted.length >> 1] as number;
}

/**
 * The beat of the display, read from the time stamps of its animation frames. A browser may round those stamps to
 * a millisecond and a busy page skips frames, but the pictures themselves appear on an even beat; the clock keeps
 * that beat: `period` is the usual time between two frames and `time` the beat nearest the latest stamp.
 */
export class FrameClock {
  period = DEFAULT_PERIOD_MS;
  time = Number.NaN;
  private last = Number.NaN;
  private readonly intervals: number[] = [];

  /**
   * Takes the time stamp of an animation frame (ms). Returns the periods that passed since the frame before: 1 on
   * time, more when the display skipped frames, 0 for the first frame and when the beat was lost (a pause, another
   * refresh rate), where the clock starts again at the stamp.
   */
  tick(stamp: number): number {
    if (!Number.isFinite(stamp)) return this.beatWithoutStamp();
    if (Number.isNaN(this.time)) {
      this.time = stamp;
      this.last = stamp;
      return 0;
    }
    this.learn(stamp - this.last);
    this.last = stamp;
    const steps = Math.round((stamp - this.time) / this.period);
    const off = stamp - (this.time + steps * this.period);
    if (steps < 1 || steps > MAX_STEPS || Math.abs(off) > LOST_SHARE * this.period) {
      this.time = stamp;
      return 0;
    }
    this.time += steps * this.period + PHASE_GAIN * off;
    return steps;
  }

  /** A frame that came without a usable time stamp counts as one period after the last; nothing before the first. */
  private beatWithoutStamp(): number {
    if (Number.isNaN(this.time)) return 0;
    this.time += this.period;
    this.last += this.period;
    return 1;
  }

  private learn(interval: number): void {
    if (!(interval > 0 && interval <= MAX_INTERVAL_MS)) return;
    this.intervals.push(interval);
    if (this.intervals.length > INTERVALS) this.intervals.shift();
    const usual = median(this.intervals);
    let sum = 0;
    let count = 0;
    for (const value of this.intervals) {
      if (value >= PACE_LOW * usual && value <= PACE_HIGH * usual) {
        sum += value;
        count += 1;
      }
    }
    this.period = Math.min(MAX_PERIOD_MS, Math.max(MIN_PERIOD_MS, sum / count));
  }
}

/**
 * The worker gets at least this long to make a picture of the trains, in whole frames: three at 60 Hz (50 ms), six
 * at 120 Hz, one where a frame takes longer than that. Measured on a loaded machine an answer took 6 ms at the median, 19 ms at
 * p95 and 46 ms at p99; and after one skipped frame at 60 Hz the instants asked for in its place still have two
 * frames.
 */
const LEAD_MS = 45;
/**
 * The lead in frames changes only when the pace has moved this share of a frame past the count in use: the pace is
 * read from time stamps and wavers by a thousandth, which at a whole number of frames would add and drop a frame of
 * lead again and again.
 */
const LEAD_SLACK = 0.2;
/** The longest lead: one frame of the slowest pace the clock follows. The worker believes instants this far ahead. */
export const MAX_LEAD_MS = MAX_PERIOD_MS + LEAD_MS;
/** After skipped frames the instants in between are asked for too, this many at most. */
const MAX_FILL = 3;
/** Frames asked for and not yet answered; beyond it the worker is behind and nothing more is asked. */
const MAX_IN_FLIGHT = 10;
/** A frame is shown from a quarter period before its instant: time stamps are not exact. */
const DUE_SHARE = 0.25;
/** A worker that has not answered for this long gets asked again. */
const STALLED_MS = 1000;

/**
 * Which instants the worker is asked to draw the trains at, and which of its answers an animation frame shows.
 *
 * A train is drawn where it is at the instant its picture appears. The worker needs a few milliseconds for a frame
 * and its answer arrives at any moment, so asking "now" and drawing the answer when it comes shows every train a
 * varying few milliseconds off: at 300 km/h four milliseconds are a third of a metre, two pixels at zoom 18, and a
 * train seems to speed up and brake from frame to frame. Instead each animation frame asks for the instant of a
 * frame a little ahead (50 ms in whole frames: three at 60 Hz) and shows the answer made for its own instant. The worker's time
 * then is hidden in the lead, and the steps the trains take on screen are the steps of the display itself. After a
 * frame the display skipped, the instants in between are asked for as well, so the frames after it are on time too.
 * An answer that comes late is shown in the next frame, and nothing made for a later instant is shown early.
 */
export class FrameSchedule<T> {
  private readonly clock = new FrameClock();
  private readonly queue: { at: number; frame: T }[] = [];
  private lastAsk = Number.NEGATIVE_INFINITY;
  private continuous = false;
  private flying = 0;
  private leadFrames = 0;
  private heardAt = Number.NEGATIVE_INFINITY;

  /** The instant of the latest animation frame on the display's beat (ms, the time base of the stamps). */
  get time(): number {
    return this.clock.time;
  }

  /** Frames asked for and not answered yet. */
  get inFlight(): number {
    return this.flying;
  }

  /** The worker answered with the frame it made for the instant `at` (undefined: for no instant, shown at once). */
  arrived(at: number | undefined, frame: T): void {
    this.flying = Math.max(0, this.flying - 1);
    this.heardAt = this.clock.time;
    this.queue.push({ at: at ?? Number.NEGATIVE_INFINITY, frame });
  }

  /**
   * One animation frame with time stamp `stamp` (ms): the frames to show in it, oldest first (the last is the one
   * for this instant), and the instants to ask the worker for, none unless `wanted`.
   */
  frame(stamp: number, wanted: boolean): { show: T[]; ask: number[] } {
    const steps = this.clock.tick(stamp);
    const now = this.clock.time;
    const period = this.clock.period;
    const show: T[] = [];
    if (Number.isNaN(now)) return { show, ask: [] };
    while (this.queue.length > 0 && (this.queue[0]?.at as number) <= now + DUE_SHARE * period) {
      show.push((this.queue.shift() as { frame: T }).frame);
    }
    const ask = wanted ? this.instants(now, period, steps) : [];
    this.continuous = wanted;
    return { show, ask };
  }

  /** The lead in whole frames at a pace: `LEAD_MS` rounded up, held until the pace has clearly left it. */
  private lead(period: number): number {
    const wanted = LEAD_MS / period;
    if (wanted > this.leadFrames + LEAD_SLACK || wanted < this.leadFrames - 1 - LEAD_SLACK) {
      this.leadFrames = Math.max(1, Math.ceil(wanted));
    }
    return this.leadFrames;
  }

  /**
   * The instants to ask for now: the one a lead ahead and, while asking goes on from frame to frame, the up to
   * `MAX_FILL` before it that were not asked for yet (frames the display skipped, a lead that grew).
   */
  private instants(now: number, period: number, steps: number): number[] {
    if (this.flying >= MAX_IN_FLIGHT) {
      if (now - this.heardAt < STALLED_MS) return [];
      this.flying = 0;
    }
    const target = now + this.lead(period) * period;
    if (steps === 0 && target < this.lastAsk - period) this.lastAsk = Number.NEGATIVE_INFINITY;
    const fill = this.continuous ? 1 + MAX_FILL : 1;
    const ask: number[] = [];
    for (let back = Math.min(fill, MAX_IN_FLIGHT - this.flying) - 1; back >= 0; back -= 1) {
      const at = target - back * period;
      if (at > this.lastAsk + period / 2 && at > now + period / 2) {
        ask.push(at);
        this.lastAsk = at;
      }
    }
    if (ask.length > 0) {
      this.flying += ask.length;
      this.heardAt = now;
    }
    return ask;
  }
}
