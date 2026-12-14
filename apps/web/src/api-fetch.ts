/** Reads that count over days of runs or ask the router take longer than a lookup. */
const SLOW = /\/(board|stats|journeys|profile|day-ribbon|fastest)\b/;
const REACH = /^\/api\/v1\/reach\b/;

export const READ_DEADLINE_MS = 15_000;
export const SLOW_READ_DEADLINE_MS = 30_000;
export const REACH_DEADLINE_MS = 60_000;

export function readDeadlineMs(url: string): number {
  if (REACH.test(url)) return REACH_DEADLINE_MS;
  return SLOW.test(url) ? SLOW_READ_DEADLINE_MS : READ_DEADLINE_MS;
}

/**
 * The browser's fetch with a deadline that covers the body too, so a connection that hangs ends as a failed read. The
 * caller's own signal stays apart: a reader tells "given up" from "too slow" by it.
 */
export function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  const own = init?.signal;
  if (typeof AbortSignal.timeout !== "function" || (own && typeof AbortSignal.any !== "function")) {
    return globalThis.fetch(input, init);
  }
  const deadline = AbortSignal.timeout(readDeadlineMs(input));
  return globalThis.fetch(input, {
    ...init,
    signal: own ? AbortSignal.any([own, deadline]) : deadline,
  });
}

/** Whether a read failed because it ran into its deadline: the server was reached or not, but did not answer in time. */
export function isPastDeadline(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}
