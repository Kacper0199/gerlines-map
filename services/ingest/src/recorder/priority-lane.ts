/** The class of a request in a lane: polled sources go ahead of sweep requests. */
export type LaneClass = "poll" | "sweep";

const ORDER: readonly LaneClass[] = ["poll", "sweep"];

/**
 * One holder at a time, handed on to the next waiter of the first class that has one, first come first
 * served inside a class; a holder is never interrupted. A waiter whose signal aborts leaves the queue.
 */
export class PriorityLane {
  private busy = false;
  private readonly waiting: Record<LaneClass, (() => void)[]> = { poll: [], sweep: [] };

  get waiters(): number {
    return this.waiting.poll.length + this.waiting.sweep.length;
  }

  /** The release function once the lane is held, or null when the signal aborted first. */
  acquire(laneClass: LaneClass, signal: AbortSignal): Promise<(() => void) | null> {
    if (signal.aborted) return Promise.resolve(null);
    if (!this.busy) {
      this.busy = true;
      return Promise.resolve(this.releaser());
    }
    return new Promise((resolve) => {
      const queue = this.waiting[laneClass];
      const grant = () => {
        signal.removeEventListener("abort", abort);
        resolve(this.releaser());
      };
      const abort = () => {
        const at = queue.indexOf(grant);
        if (at >= 0) queue.splice(at, 1);
        resolve(null);
      };
      queue.push(grant);
      signal.addEventListener("abort", abort, { once: true });
    });
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const laneClass of ORDER) {
        const next = this.waiting[laneClass].shift();
        if (next) {
          next();
          return;
        }
      }
      this.busy = false;
    };
  }
}
