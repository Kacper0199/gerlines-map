import { type Clock, type TimerHost, wallClock } from "../clock.ts";

interface Timer {
  readonly at: number;
  readonly seq: number;
  readonly fire: () => void;
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * A virtual clock for tests that can sleep as the recorder's Docker VM does: `suspend` moves the wall clock forward
 * while every timer stands still with the time it had left. Its waits are the production `wallClock` built on these
 * timers; `singleTimer` gives the waits of the code before they followed the wall clock, one timer each. Time moves only
 * when `runUntil` advances it, timer by timer.
 */
export class SleepingClock implements Clock {
  private monotonicNow = 0;
  private offset: number;
  private seq = 0;
  private timers: Timer[] = [];
  private readonly waits: Clock;
  private readonly single: boolean;

  constructor(start: number, options: { readonly singleTimer?: boolean } = {}) {
    this.offset = start;
    this.single = options.singleTimer ?? false;
    const host: TimerHost = {
      now: () => this.now(),
      monotonic: () => this.monotonicNow,
      setTimer: (fire, ms) => this.schedule(fire, ms),
      clearTimer: (handle) => {
        this.timers = this.timers.filter((timer) => timer !== handle);
      },
    };
    this.waits = wallClock(host);
  }

  now(): number {
    return this.monotonicNow + this.offset;
  }

  monotonic(): number {
    return this.monotonicNow;
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (!this.single) return this.waits.sleep(ms, signal);
    if (signal?.aborted || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        this.timers = this.timers.filter((other) => other !== timer);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = this.schedule(done, ms);
      signal?.addEventListener("abort", done, { once: true });
    });
  }

  /** The machine sleeps for `ms`: the wall clock jumps, the timers keep the time they had left. */
  suspend(ms: number): void {
    this.offset += ms;
  }

  /** Fires every timer due up to the wall instant `end` in time order, letting pending work settle after each. */
  async runUntil(end: number): Promise<void> {
    for (;;) {
      await settle();
      let next: Timer | null = null;
      for (const timer of this.timers) {
        if (next === null || timer.at < next.at || (timer.at === next.at && timer.seq < next.seq)) {
          next = timer;
        }
      }
      if (next === null || next.at + this.offset > end) break;
      this.monotonicNow = Math.max(this.monotonicNow, next.at);
      this.timers = this.timers.filter((timer) => timer !== next);
      next.fire();
    }
    this.monotonicNow = Math.max(this.monotonicNow, end - this.offset);
    await settle();
  }

  private schedule(fire: () => void, ms: number): Timer {
    const timer: Timer = { at: this.monotonicNow + Math.max(0, ms), seq: this.seq++, fire };
    this.timers.push(timer);
    return timer;
  }
}
