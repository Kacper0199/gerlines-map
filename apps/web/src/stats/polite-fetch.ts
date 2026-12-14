import { apiFetch } from "../api-fetch.ts";
import type { FetchLike } from "./stats-client.ts";

/** How long a refused read waits before it asks again; the server names 5 s, its queries end sooner. */
export const BUSY_RETRIES_MS = [1_200, 2_500, 5_000] as const;

const stopped = (signal: AbortSignal | null | undefined) =>
  signal?.reason ?? new DOMException("aborted", "AbortError");

/** Settles with `work`, or rejects as soon as the read is given up, so a given up read never holds the queue. */
function orStopped<T>(work: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    if (signal.aborted) reject(stopped(signal));
    signal.addEventListener("abort", () => reject(stopped(signal)), { once: true });
    work.then(resolve, reject);
  });
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The API's read gate was full: a 503 that names a wait. A 503 without one is a failure and not a queue. */
function isBusy(response: Response): boolean {
  return response.status === 503 && response.headers?.get("retry-after") != null;
}

/**
 * A fetch that runs one read after the other and asks a busy API again by itself. The API answers six statistics
 * queries at a time and one panel asks for more than that, so sections that asked at once would refuse each other.
 */
export function politeFetch(
  send: FetchLike = (input, init) => apiFetch(input, init),
  waits: readonly number[] = BUSY_RETRIES_MS,
): FetchLike {
  let tail: Promise<unknown> = Promise.resolve();
  const read = async (input: string, init?: RequestInit): Promise<Response> => {
    for (const wait of waits) {
      if (init?.signal?.aborted) throw stopped(init.signal);
      const response = await send(input, init);
      if (!isBusy(response)) return response;
      await pause(wait);
      if (init?.signal?.aborted) throw stopped(init.signal);
    }
    return send(input, init);
  };
  return (input, init) => {
    const turn = tail.then(() => orStopped(read(input, init), init?.signal));
    tail = turn.catch(() => undefined);
    return turn;
  };
}

/** The one queue of the statistics panel. */
export const panelFetch: FetchLike = politeFetch();
