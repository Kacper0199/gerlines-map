import { useCallback, useEffect, useState } from "react";
import { isPastDeadline } from "../api-fetch.ts";
import { useAutoRetry } from "../hooks/use-auto-retry.ts";
import { panelFetch } from "./polite-fetch.ts";
import { failureOf, retryAfterOf, type StatsFailed } from "./stats-client.ts";

interface Contract<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

export type ResourceView<T> =
  | { readonly state: "idle" }
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly data: T }
  | { readonly state: "failed"; readonly failure: StatsFailed };

export async function fetchResource<T>(
  url: string,
  contract: Contract<T>,
  signal?: AbortSignal,
): Promise<{ readonly kind: "ok"; readonly data: T } | StatsFailed> {
  let response: Response;
  try {
    response = await panelFetch(url, {
      headers: { accept: "application/json" },
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return { kind: isPastDeadline(error) ? "timeout" : "unreachable" };
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const retryAfterS = retryAfterOf(response.headers?.get("retry-after") ?? null);
    const kind = failureOf(response.status, body);
    return retryAfterS === undefined ? { kind } : { kind, retryAfterS };
  }
  const parsed = contract.safeParse(body);
  return parsed.success ? { kind: "ok", data: parsed.data } : { kind: "unreadable" };
}

/** One answer of the API read by its contract; a null `url` asks nothing. */
export function useResource<T>(
  url: string | null,
  contract: Contract<T>,
): { view: ResourceView<T>; retry: () => void } {
  const [view, setView] = useState<ResourceView<T>>({ state: url === null ? "idle" : "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (url === null) {
      setView({ state: "idle" });
      return;
    }
    const controller = new AbortController();
    setView({ state: "loading" });
    fetchResource(url, contract, controller.signal).then(
      (answer) => {
        if (controller.signal.aborted) return;
        setView(
          answer.kind === "ok"
            ? { state: "ready", data: answer.data }
            : { state: "failed", failure: answer },
        );
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [url, contract, attempt]);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  useAutoRetry(view.state === "failed" ? view.failure : null, view.state === "ready", retry);
  return { view, retry };
}
