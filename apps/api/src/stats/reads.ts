/** Statistics queries run at once in this process, over all statistics and reliability requests: the pool size. */
export const STATS_READS_MAX = 6;

/** How long a read of a serving gate waits in line for its queries before it is refused. */
export const READ_WAIT_MS = 4_000;

/**
 * The most queries each statistics read runs at once (`StatsService`), which it takes from the gate. The read of the
 * sources block follows the refresh time in the same turn, so it adds none.
 */
export const STATS_READ_QUERIES = {
  network: 6,
  land: 5,
  station: 4,
  train: 3,
  line: 3,
  segments: 2,
  rhythm: 2,
  stations: 2,
} as const;

/** The process-wide reads stayed taken for the whole wait: the caller answers 503 and the client tries again. */
export class StatsBusyError extends Error {
  constructor() {
    super("statistics reads are all taken");
    this.name = "StatsBusyError";
  }
}

/** The waiting line holds at most this many reads per place of the gate; a further read is refused at once. */
export const WAITING_PER_SLOT = 4;
/** Reads one client may have waiting in line at once. */
export const WAITING_PER_CLIENT = 2;

export interface EnterOptions {
  /** Who asks, so one client cannot fill the line. */
  readonly client?: string | undefined;
  /** A given up request leaves the line at once. */
  readonly signal?: AbortSignal | undefined;
}

export interface ReadGate {
  /** Takes the queries now, or refuses at once when they do not fit or reads wait in line. */
  tryEnter(queries?: number): boolean;
  /**
   * Takes the queries, first come first served, waiting up to the gate's wait; false when the wait ran out, the line
   * is full, the client already waits with `WAITING_PER_CLIENT` reads or the request was given up.
   */
  enter(queries?: number, options?: EnterOptions): Promise<boolean>;
  leave(queries?: number): void;
  inFlight(): number;
  waiting(): number;
  /** Calls `listener` once, the next time a read leaves the gate. */
  whenFree(listener: () => void): void;
}

export interface ReadGateOptions {
  /** How long `enter` waits for room; 0 refuses at once like `tryEnter`. */
  readonly waitMs?: number;
}

interface Waiter {
  readonly share: number;
  readonly client: string | undefined;
  readonly admit: () => void;
}

/**
 * Counts the queries running in this process and holds a read whose queries would go above `max` in a first come
 * first served line until room frees up or its wait runs out. A read of more queries than `max` counts as `max`, so
 * it runs alone. The line holds at most `WAITING_PER_SLOT` reads per place and `WAITING_PER_CLIENT` of one client.
 */
export function readGate(
  max: number = STATS_READS_MAX,
  { waitMs = 0 }: ReadGateOptions = {},
): ReadGate {
  let running = 0;
  const line: Waiter[] = [];
  let listeners: (() => void)[] = [];
  const share = (queries: number) => Math.min(Math.max(1, queries), max);
  const fits = (queries: number) => running + share(queries) <= max;
  const waitingOf = (client: string) => line.filter((waiter) => waiter.client === client).length;
  const admitWaiting = () => {
    for (let next = line[0]; next && running + next.share <= max; next = line[0]) {
      line.shift();
      running += next.share;
      next.admit();
    }
  };
  return {
    tryEnter(queries = 1) {
      if (line.length > 0 || !fits(queries)) return false;
      running += share(queries);
      return true;
    },
    enter(queries = 1, { client, signal }: EnterOptions = {}) {
      if (signal?.aborted) return Promise.resolve(false);
      if (line.length === 0 && fits(queries)) {
        running += share(queries);
        return Promise.resolve(true);
      }
      if (
        waitMs <= 0 ||
        line.length >= WAITING_PER_SLOT * max ||
        (client !== undefined && waitingOf(client) >= WAITING_PER_CLIENT)
      ) {
        return Promise.resolve(false);
      }
      return new Promise<boolean>((resolve) => {
        const giveUp = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", giveUp);
          const at = line.indexOf(waiter);
          if (at >= 0) line.splice(at, 1);
          admitWaiting();
          resolve(false);
        };
        const timer = setTimeout(giveUp, waitMs);
        const waiter: Waiter = {
          share: share(queries),
          client,
          admit: () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", giveUp);
            resolve(true);
          },
        };
        signal?.addEventListener("abort", giveUp, { once: true });
        line.push(waiter);
      });
    },
    leave(queries = 1) {
      running = Math.max(0, running - share(queries));
      admitWaiting();
      const called = listeners;
      listeners = [];
      for (const listener of called) listener();
    },
    inFlight: () => running,
    waiting: () => line.length,
    whenFree(listener) {
      listeners.push(listener);
    },
  };
}

/**
 * Runs `read` inside the gate, waiting in line as long as the gate allows, or fails with `StatsBusyError` when its
 * queries found no room in that time.
 */
export async function gated<T>(
  gate: ReadGate,
  read: () => Promise<T>,
  queries = 1,
  options: EnterOptions = {},
): Promise<T> {
  if (!(await gate.enter(queries, options))) throw new StatsBusyError();
  try {
    return await read();
  } finally {
    gate.leave(queries);
  }
}
