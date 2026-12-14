export interface SingleFlight {
  /** Runs `read` unless the same key is already being read, in which case it shares that read's outcome. */
  run<T>(key: string, read: () => Promise<T>): Promise<T>;
  size(): number;
}

/**
 * Identical reads in flight at the same time run once; nothing is kept after the read settles. A request that joins
 * shares the first one's whole outcome, its wait in a read gate included: it may be refused when that wait runs out a
 * moment after it joined, which costs it at most one retry. So that one request cannot fail the others, the reads
 * shared here are not given the first request's abort signal.
 */
export function singleFlight(): SingleFlight {
  const inFlight = new Map<string, Promise<unknown>>();
  return {
    run<T>(key: string, read: () => Promise<T>): Promise<T> {
      const running = inFlight.get(key);
      if (running) return running as Promise<T>;
      const started = read().finally(() => inFlight.delete(key));
      inFlight.set(key, started);
      return started;
    },
    size: () => inFlight.size,
  };
}
