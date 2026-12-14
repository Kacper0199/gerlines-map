import { useCallback, useEffect, useRef, useState } from "react";
import { useAutoRetry } from "../hooks/use-auto-retry.ts";
import type { Fetched, LinesFailure } from "./lines-client.ts";

export interface Page<Item> {
  readonly items: readonly Item[];
  readonly nextCursor: string | null;
}

export interface Pages<T, Item> {
  readonly status: "loading" | "ready" | "failed";
  /** The first page's answer, for its totals and facets; kept while another filter loads. */
  readonly first: T | undefined;
  readonly items: readonly Item[];
  readonly hasMore: boolean;
  readonly loadingMore: boolean;
  readonly failure: LinesFailure | null;
  more(): void;
  retry(): void;
}

interface Held<T, Item> {
  readonly key: string;
  readonly status: "loading" | "ready" | "failed";
  readonly first: T | undefined;
  readonly items: readonly Item[];
  readonly nextCursor: string | null;
  readonly loadingMore: boolean;
  readonly failure: LinesFailure | null;
}

/**
 * A list read page by page with a cursor. A new `key` (another filter) starts again from the first page and keeps
 * the last list on screen until the new one arrives; `more` reads the next page onto the end.
 */
export function usePages<T, Item>(
  key: string | null,
  load: (cursor: string | null, signal: AbortSignal) => Promise<Fetched<T>>,
  pageOf: (answer: T) => Page<Item>,
): Pages<T, Item> {
  const [held, setHeld] = useState<Held<T, Item> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const loader = useRef({ load, pageOf });
  loader.current = { load, pageOf };
  const running = useRef<AbortController | null>(null);

  useEffect(() => {
    if (key === null) return;
    void attempt;
    const controller = new AbortController();
    running.current?.abort();
    running.current = controller;
    setHeld((before) => ({
      key,
      status: "loading",
      first: before?.first,
      items: before?.items ?? [],
      nextCursor: null,
      loadingMore: false,
      failure: null,
    }));
    loader.current.load(null, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        if (result.kind !== "ok") {
          setHeld((before) => ({
            key,
            status: "failed",
            first: before?.first,
            items: [],
            nextCursor: null,
            loadingMore: false,
            failure: result.kind,
          }));
          return;
        }
        const page = loader.current.pageOf(result.data);
        setHeld({
          key,
          status: "ready",
          first: result.data,
          items: page.items,
          nextCursor: page.nextCursor,
          loadingMore: false,
          failure: null,
        });
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [key, attempt]);

  const latest = useRef(held);
  latest.current = held;
  const more = useCallback(() => {
    const before = latest.current;
    if (before?.status !== "ready" || before.loadingMore || !before.nextCursor) return;
    const { key: forKey, nextCursor } = before;
    const controller = new AbortController();
    running.current = controller;
    latest.current = { ...before, loadingMore: true };
    setHeld(latest.current);
    loader.current.load(nextCursor, controller.signal).then(
      (result) => {
        if (controller.signal.aborted) return;
        setHeld((now) => {
          if (!now || now.key !== forKey) return now;
          if (result.kind !== "ok") return { ...now, loadingMore: false, failure: result.kind };
          const page = loader.current.pageOf(result.data);
          return {
            ...now,
            items: [...now.items, ...page.items],
            nextCursor: page.nextCursor,
            loadingMore: false,
            failure: null,
          };
        });
      },
      () => undefined,
    );
  }, []);

  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  const failed = held?.status === "failed" && held.failure !== null ? held.failure : null;
  useAutoRetry(failed && { kind: failed }, held?.status === "ready", retry);
  return {
    status: held?.status ?? "loading",
    first: held?.first,
    items: held?.items ?? [],
    hasMore: held?.status === "ready" && held.nextCursor !== null,
    loadingMore: held?.loadingMore ?? false,
    failure: held?.failure ?? null,
    more,
    retry,
  };
}
