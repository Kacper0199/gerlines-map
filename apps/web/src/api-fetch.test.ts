import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch, readDeadlineMs } from "./api-fetch.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function hanging() {
  vi.stubGlobal(
    "fetch",
    (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      }),
  );
}

describe("apiFetch", () => {
  it("ends a read that hangs and leaves the caller's signal alone", async () => {
    hanging();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(
      AbortSignal.abort(new DOMException("late", "TimeoutError")),
    );
    const deadline = new AbortController();
    vi.mocked(AbortSignal.timeout).mockReturnValue(deadline.signal);
    const own = new AbortController();
    const read = apiFetch("/api/v1/lines", { signal: own.signal });
    deadline.abort(new DOMException("late", "TimeoutError"));
    await expect(read).rejects.toMatchObject({ name: "TimeoutError" });
    expect(own.signal.aborted).toBe(false);
    expect(AbortSignal.timeout).toHaveBeenCalledWith(15_000);
  });

  it("still ends when the caller gives up", async () => {
    hanging();
    const own = new AbortController();
    const read = apiFetch("/api/v1/search?q=ab", { signal: own.signal });
    own.abort();
    await expect(read).rejects.toMatchObject({ name: "AbortError" });
  });

  it("gives boards, statistics and the router longer", () => {
    expect(readDeadlineMs("/api/v1/stations/x/board?minutes=60")).toBe(30_000);
    expect(readDeadlineMs("/api/v1/stats/period")).toBe(30_000);
    expect(readDeadlineMs("/api/v1/journeys?from=a")).toBe(30_000);
    expect(readDeadlineMs("/api/v1/reach?from=a")).toBe(60_000);
    expect(readDeadlineMs("/api/v1/status")).toBe(15_000);
  });
});
