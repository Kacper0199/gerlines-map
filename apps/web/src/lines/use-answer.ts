import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAutoRetry } from "../hooks/use-auto-retry.ts";
import type { Fetched, LinesFailure } from "./lines-client.ts";

export type Answer<T> =
  | { readonly status: "idle" }
  | { readonly status: "loading"; readonly data?: T }
  | { readonly status: "ready"; readonly data: T }
  | {
      readonly status: "failed";
      readonly failure: LinesFailure;
      readonly retryAfterS?: number;
      readonly data?: T;
    };

export type AnswerWithRetry<T> = Answer<T> & { retry(): void };

const IDLE = { status: "idle" } as const;

interface Held<T> {
  readonly family: string;
  readonly key: string;
  readonly answer: Answer<T>;
  /** The family was not found, kept while it is asked again. */
  readonly absent: boolean;
}

/**
 * One read of the API per `key`. While the `family` stays the same (the same line a minute later) the last answer
 * stays on screen until the next one arrives, and a failed refresh keeps it too. `key` null asks nothing. Once the
 * family is not found, a later key of it asks nothing either until `recheck` changes or a retry asks again.
 */
export function useAnswer<T>(
  family: string | null,
  key: string | null,
  load: (signal: AbortSignal) => Promise<Fetched<T>>,
  recheck: string | null = null,
): AnswerWithRetry<T> {
  const [held, setHeld] = useState<Held<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const loader = useRef(load);
  loader.current = load;
  const absent = useRef<{
    readonly family: string;
    readonly attempt: number;
    readonly recheck: string | null;
  } | null>(null);
  const wake = held?.family === family && held.absent ? recheck : null;
  const wakeRef = useRef(recheck);
  wakeRef.current = recheck;
  useEffect(() => {
    if (family === null || key === null) {
      setHeld(null);
      return;
    }
    const known = absent.current;
    if (
      known !== null &&
      known.family === family &&
      known.attempt === attempt &&
      known.recheck === wake
    ) {
      return;
    }
    const controller = new AbortController();
    const kept = (before: Held<T> | null): T | undefined =>
      before?.family === family && before.answer.status !== "idle" ? before.answer.data : undefined;
    setHeld((before) => {
      const data = kept(before);
      return {
        family,
        key,
        answer: data === undefined ? { status: "loading" } : { status: "loading", data },
        absent: before?.family === family && before.absent,
      };
    });
    void attempt;
    loader.current(controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        absent.current =
          result.kind === "not-found" ? { family, attempt, recheck: wakeRef.current } : null;
        setHeld((before) => {
          if (result.kind === "ok") {
            return { family, key, answer: { status: "ready", data: result.data }, absent: false };
          }
          const data = kept(before);
          return {
            family,
            key,
            absent: result.kind === "not-found",
            answer: {
              status: "failed",
              failure: result.kind,
              ...(result.retryAfterS === undefined ? {} : { retryAfterS: result.retryAfterS }),
              ...(data === undefined ? {} : { data }),
            },
          };
        });
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [family, key, attempt, wake]);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  const answer: Answer<T> =
    held !== null && held.family === family && key !== null ? held.answer : IDLE;
  useAutoRetry(
    answer.status === "failed" ? { kind: answer.failure, retryAfterS: answer.retryAfterS } : null,
    answer.status === "ready",
    retry,
  );
  return useMemo(() => ({ ...answer, retry }), [answer, retry]);
}

/** The data of an answer in any state that still holds some. */
export function dataOf<T>(answer: Answer<T>): T | undefined {
  return answer.status === "idle" ? undefined : answer.data;
}
