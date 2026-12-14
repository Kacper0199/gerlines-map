import { useEffect, useRef } from "react";

const FIRST_MS = 15_000;
const LONGEST_MS = 120_000;
/** Asking again cannot change these answers: the server has no such data or refuses the question itself. */
const SETTLED: ReadonlySet<string> = new Set(["not-configured", "not-found", "invalid"]);

export function autoRetryDelay(tries: number, retryAfterS = 0): number {
  return Math.max(retryAfterS * 1000, Math.min(FIRST_MS * 2 ** tries, LONGEST_MS));
}

export interface AutoRetryFailure {
  readonly kind: string;
  readonly retryAfterS?: number | undefined;
}

/**
 * Asks again by itself after a failed read, 15 s later and then ever more rarely up to two minutes. `recovered` says
 * that an answer is there, which starts the waits over.
 */
export function useAutoRetry(
  failure: AutoRetryFailure | null,
  recovered: boolean,
  retry: () => void,
): void {
  const tries = useRef(0);
  const kind = failure?.kind ?? null;
  const retryAfterS = failure?.retryAfterS;
  useEffect(() => {
    if (recovered) tries.current = 0;
  }, [recovered]);
  useEffect(() => {
    if (kind === null || SETTLED.has(kind)) return undefined;
    const timer = setTimeout(
      () => {
        tries.current += 1;
        retry();
      },
      autoRetryDelay(tries.current, retryAfterS),
    );
    return () => clearTimeout(timer);
  }, [kind, retryAfterS, retry]);
}
