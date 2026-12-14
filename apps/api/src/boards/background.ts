import { monotonicNow } from "../monotonic.ts";
import type { ReadGate } from "../stats/reads.ts";
import { throttledLog } from "../throttled-log.ts";

/** Builds that may wait for the one that runs; a further one is left to the request that needs it. */
export const BACKGROUND_WAITING_MAX = 4;

export interface Background {
  /**
   * Runs `build` soon, when the gate has room, unless the same key runs or waits or the line is full; true when it
   * was taken.
   */
  run(key: string, build: () => Promise<unknown>): boolean;
}

interface Waiting {
  readonly key: string;
  readonly build: () => Promise<unknown>;
}

/** Builds nobody waits for, one at a time, each in a place of the gate the requests are counted in. */
export function backgroundBuilds(
  gate: ReadGate,
  logger: { error(line: string): void },
  now: () => number = monotonicNow,
): Background {
  const log = throttledLog((line) => logger.error(line), now);
  const waiting: Waiting[] = [];
  let running: string | null = null;
  let listening = false;

  const next = () => {
    if (running !== null) return;
    const item = waiting[0];
    if (!item) return;
    if (!gate.tryEnter()) {
      if (!listening) {
        listening = true;
        gate.whenFree(() => {
          listening = false;
          next();
        });
      }
      return;
    }
    waiting.shift();
    running = item.key;
    void finish(item);
  };
  const finish = async ({ key, build }: Waiting) => {
    try {
      await build();
    } catch (error) {
      log(`${key} failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      running = null;
      gate.leave();
      next();
    }
  };

  return {
    run(key, build) {
      if (running === key || waiting.some((item) => item.key === key)) return false;
      if (waiting.length >= BACKGROUND_WAITING_MAX) return false;
      waiting.push({ key, build });
      next();
      return true;
    },
  };
}
