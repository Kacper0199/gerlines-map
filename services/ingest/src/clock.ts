export interface Clock {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  /** A clock that stands still while the machine sleeps, where the host has one: wall minus it is the sleep. */
  monotonic?(): number;
}

/** The longest a wait goes without looking at the wall clock. */
export const WALL_CLOCK_STEP_MS = 15_000;

/** The time sources and timers a wall-clock wait is built from. */
export interface TimerHost {
  /** The wall clock in epoch ms: after a sleep of the machine it jumps forward to the present. */
  now(): number;
  /** A clock that never steps: it stands still while the machine or its virtual machine sleeps. */
  monotonic(): number;
  /** A timer on the monotonic clock, so it stands still during a sleep too. */
  setTimer(fire: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

/**
 * A clock whose wait of `ms` ends when the wall clock has passed its start plus `ms`, looked at every `stepMs` at
 * most, or when `ms` of monotonic time have passed, whichever comes first. Timers stand still while the machine
 * sleeps, so one timer would sleep its whole remaining time again after the wake; this wait, when its target passed
 * during the sleep, ends within one step of the wake. A step of the wall clock backwards never makes a wait longer
 * than `ms`. An abort ends the wait at once.
 */
export function wallClock(host: TimerHost, stepMs: number = WALL_CLOCK_STEP_MS): Clock {
  return {
    now: () => host.now(),
    monotonic: () => host.monotonic(),
    sleep: (ms, signal) =>
      new Promise((resolve) => {
        if (signal?.aborted || !(ms > 0)) {
          resolve();
          return;
        }
        const wallEnd = host.now() + ms;
        const monotonicEnd = host.monotonic() + ms;
        let timer: unknown = null;
        const finish = () => {
          if (timer !== null) host.clearTimer(timer);
          timer = null;
          signal?.removeEventListener("abort", finish);
          resolve();
        };
        const step = () => {
          timer = null;
          const left = Math.min(wallEnd - host.now(), monotonicEnd - host.monotonic());
          if (left > 0) timer = host.setTimer(step, Math.min(left, stepMs));
          else finish();
        };
        signal?.addEventListener("abort", finish, { once: true });
        step();
      }),
  };
}

/** The process's own clocks: `Date.now()`, `performance.now()` and `setTimeout`, looked up at each call. */
export const SYSTEM_TIMERS: TimerHost = {
  now: () => Date.now(),
  monotonic: () => performance.now(),
  setTimer: (fire, ms) => setTimeout(fire, ms),
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export const systemClock: Clock = wallClock(SYSTEM_TIMERS);

/**
 * Calls `expire` once `ms` have passed on `clock` (the system clock: a wait that follows the wall clock), unless the
 * returned function cancels it first. A request deadline built on it ends within one step of a wake that passed it,
 * so a request in flight while the machine sleeps cannot hold its fetch slot for the rest of its deadline again.
 */
export function startDeadline(
  ms: number,
  expire: () => void,
  clock: Clock = systemClock,
): () => void {
  const cancel = new AbortController();
  void clock.sleep(ms, cancel.signal).then(() => {
    if (!cancel.signal.aborted) expire();
  });
  return () => cancel.abort();
}

export function isoUtc(epochMs: number): string {
  return new Date(epochMs).toISOString();
}

export function utcDate(epochMs: number): string {
  return isoUtc(epochMs).slice(0, 10);
}

export function utcHour(epochMs: number): string {
  return isoUtc(epochMs).slice(11, 13);
}
