interface Queued {
  readonly controller: AbortController;
  waiting: number;
  always: boolean;
}

/**
 * The reads a cache shares between answers while they wait in a read gate's line, each with the signal it leaves the
 * line by. That signal aborts only once every answer that joined the read has given up; an answer without a signal of
 * its own waits as long as the gate lets it. Once the read has its turn, giving up no longer touches it.
 */
export class QueuedReads {
  readonly #reads = new Map<string, Queued>();

  /** A new queued read of `key`, and the signal it leaves the line by; answers join it with `join`. */
  open(key: string): AbortSignal {
    const queued: Queued = { controller: new AbortController(), waiting: 0, always: false };
    this.#reads.set(key, queued);
    return queued.controller.signal;
  }

  /** The answer of `signal` waits for the queued read of `key`, if one waits in line. */
  join(key: string, signal: AbortSignal | undefined): void {
    const queued = this.#reads.get(key);
    if (!queued) return;
    if (signal === undefined) {
      queued.always = true;
      return;
    }
    if (signal.aborted) {
      this.#giveUp(key, queued);
      return;
    }
    queued.waiting += 1;
    signal.addEventListener(
      "abort",
      () => {
        queued.waiting -= 1;
        this.#giveUp(key, queued);
      },
      { once: true },
    );
  }

  /** The read of `signal` has its turn or has ended. */
  started(key: string, signal: AbortSignal): void {
    if (this.#reads.get(key)?.controller.signal === signal) this.#reads.delete(key);
  }

  waiting(): number {
    return this.#reads.size;
  }

  #giveUp(key: string, queued: Queued): void {
    if (queued.waiting > 0 || queued.always || this.#reads.get(key) !== queued) return;
    this.#reads.delete(key);
    queued.controller.abort();
  }
}
