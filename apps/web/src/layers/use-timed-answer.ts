import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "../api-fetch.ts";

export const RETRY_MS = 30_000;
/** A playback at high speed passes many steps a second; the answer is asked for once the clock rests this long. */
export const SETTLE_MS = 400;

export interface TimedAnswer<T> {
  readonly phase: "idle" | "loading" | "ready" | "error";
  /** The last good answer, kept while the next one loads. */
  readonly answer: T | null;
}

const IDLE = { phase: "idle", answer: null } as const;

function holds(body: unknown, needs: readonly string[]): boolean {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
  return needs.every((key) => (body as Record<string, unknown>)[key] != null);
}

class MissingAnswer extends Error {}

export interface RetriedAnswer<T> extends TimedAnswer<T> {
  /** Asks again now, for a Try again button; the automatic retry keeps its own time. */
  readonly retry: () => void;
}

export interface TimedAnswerOptions {
  /** Called with the address that answered 404; the reader then decides, and the hook does not ask it again. */
  readonly missing?: (url: string) => void;
}

async function answerOf<T>(url: string, needs: readonly string[], signal: AbortSignal): Promise<T> {
  const response = await apiFetch(url, { signal, headers: { accept: "application/json" } });
  if (response.status === 404) throw new MissingAnswer();
  if (!response.ok) throw new Error(`status ${response.status}`);
  const body: unknown = await response.json();
  if (!holds(body, needs)) throw new Error("not the answer asked for");
  return body as T;
}

/**
 * Reads a JSON answer whenever the address changes and again after a failure; null reads nothing and keeps nothing.
 * `needs` names the fields its readers use without asking: a body without one of them counts as a failure, so a
 * garbled answer never reaches the map.
 */
export function useTimedAnswer<T>(
  url: string | null,
  needs: readonly (keyof T & string)[],
  { missing }: TimedAnswerOptions = {},
): RetriedAnswer<T> {
  const [held, setHeld] = useState<TimedAnswer<T>>(IDLE);
  const [tries, setTries] = useState(0);
  const needed = needs.join(" ");
  const missingRef = useRef(missing);
  useEffect(() => {
    missingRef.current = missing;
  });
  useEffect(() => {
    if (url === null) {
      setHeld(IDLE);
      return;
    }
    const abort = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const answer = await answerOf<T>(url, needed.split(" "), abort.signal);
        if (!abort.signal.aborted) setHeld({ phase: "ready", answer });
      } catch (error) {
        if (abort.signal.aborted) return;
        setHeld({ phase: "error", answer: null });
        if (error instanceof MissingAnswer && missingRef.current) {
          missingRef.current(url);
          return;
        }
        retry = setTimeout(() => setTries((count) => count + 1), RETRY_MS);
      }
    };
    setHeld((last) => (last.phase === "idle" ? { phase: "loading", answer: null } : last));
    const settle = setTimeout(() => void read(), held.phase === "idle" ? 0 : SETTLE_MS);
    return () => {
      abort.abort();
      clearTimeout(settle);
      clearTimeout(retry);
    };
  }, [url, tries, needed]);
  const retry = useCallback(() => setTries((count) => count + 1), []);
  return useMemo(() => ({ ...held, retry }), [held, retry]);
}
