// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Fetched } from "./lines-client.ts";
import { dataOf, useAnswer } from "./use-answer.ts";
import { usePages } from "./use-pages.ts";
import { pinnedInstant } from "./world-clock.ts";

afterEach(cleanup);

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("useAnswer", () => {
  it("asks nothing without a key", () => {
    const load = vi.fn();
    const { result } = renderHook(() => useAnswer<number>(null, null, load));
    expect(result.current.status).toBe("idle");
    expect(load).not.toHaveBeenCalled();
  });

  it("keeps the last answer on screen while the same line is read a minute later", async () => {
    const second = deferred<Fetched<number>>();
    const load = vi
      .fn<(signal: AbortSignal) => Promise<Fetched<number>>>()
      .mockResolvedValueOnce({ kind: "ok", data: 1 })
      .mockReturnValueOnce(second.promise);
    const { result, rerender } = renderHook(({ key }) => useAnswer("line", key, load), {
      initialProps: { key: "line|10:00" },
    });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    rerender({ key: "line|10:01" });
    await waitFor(() => expect(result.current.status).toBe("loading"));
    expect(dataOf(result.current)).toBe(1);
    await act(async () => second.resolve({ kind: "ok", data: 2 }));
    expect(dataOf(result.current)).toBe(2);
  });

  it("keeps the last answer when a refresh fails, and drops it for another line", async () => {
    const load = vi
      .fn<(signal: AbortSignal) => Promise<Fetched<number>>>()
      .mockResolvedValueOnce({ kind: "ok", data: 1 })
      .mockResolvedValueOnce({ kind: "unavailable" })
      .mockResolvedValueOnce({ kind: "not-found" });
    const { result, rerender } = renderHook(({ family, key }) => useAnswer(family, key, load), {
      initialProps: { family: "a", key: "a|1" },
    });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    rerender({ family: "a", key: "a|2" });
    await waitFor(() => expect(result.current.status).toBe("failed"));
    expect(dataOf(result.current)).toBe(1);
    rerender({ family: "b", key: "b|1" });
    await waitFor(() =>
      expect(result.current).toMatchObject({ status: "failed", failure: "not-found" }),
    );
    expect(dataOf(result.current)).toBeUndefined();
  });

  it("does not ask a later minute again once the line was not found", async () => {
    const load = vi
      .fn<(signal: AbortSignal) => Promise<Fetched<number>>>()
      .mockResolvedValue({ kind: "not-found" });
    const { result, rerender } = renderHook(({ key }) => useAnswer("zzz.nobody", key, load), {
      initialProps: { key: "zzz.nobody|10:00" },
    });
    await waitFor(() =>
      expect(result.current).toMatchObject({ status: "failed", failure: "not-found" }),
    );
    rerender({ key: "zzz.nobody|10:01" });
    rerender({ key: "zzz.nobody|10:02" });
    await act(async () => undefined);
    expect(load).toHaveBeenCalledTimes(1);
    expect(result.current).toMatchObject({ status: "failed", failure: "not-found" });
    act(() => result.current.retry());
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });

  it("asks a line that was not found again once the map's time reaches the next recheck", async () => {
    const load = vi
      .fn<(signal: AbortSignal) => Promise<Fetched<number>>>()
      .mockResolvedValue({ kind: "not-found" });
    const { result, rerender } = renderHook(
      ({ key, recheck }) => useAnswer("zzz.nobody", key, load, recheck),
      { initialProps: { key: "zzz.nobody|10:00", recheck: "2026-11-13|50" } },
    );
    await waitFor(() => expect(result.current.status).toBe("failed"));
    rerender({ key: "zzz.nobody|10:01", recheck: "2026-11-13|50" });
    await act(async () => undefined);
    expect(load).toHaveBeenCalledTimes(1);
    rerender({ key: "zzz.nobody|10:12", recheck: "2026-11-13|51" });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });

  it("asks again on retry", async () => {
    const load = vi
      .fn<(signal: AbortSignal) => Promise<Fetched<number>>>()
      .mockResolvedValueOnce({ kind: "unreachable" })
      .mockResolvedValueOnce({ kind: "ok", data: 5 });
    const { result } = renderHook(() => useAnswer("a", "a|1", load));
    await waitFor(() => expect(result.current.status).toBe("failed"));
    act(() => result.current.retry());
    await waitFor(() => expect(dataOf(result.current)).toBe(5));
  });
});

interface Listed {
  readonly items: readonly string[];
  readonly next: string | null;
}

describe("usePages", () => {
  const pageOf = (answer: Listed) => ({ items: answer.items, nextCursor: answer.next });

  it("reads the next page onto the end and stops at the last", async () => {
    const load = vi.fn(
      async (cursor: string | null): Promise<Fetched<Listed>> =>
        cursor === null
          ? { kind: "ok", data: { items: ["a", "b"], next: "2" } }
          : { kind: "ok", data: { items: ["c"], next: null } },
    );
    const { result } = renderHook(() => usePages("list", load, pageOf));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.hasMore).toBe(true);
    act(() => result.current.more());
    await waitFor(() => expect(result.current.items).toEqual(["a", "b", "c"]));
    expect(result.current.hasMore).toBe(false);
    act(() => result.current.more());
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("does not read one page twice when asked twice", async () => {
    const next = deferred<Fetched<Listed>>();
    const load = vi
      .fn<(cursor: string | null) => Promise<Fetched<Listed>>>()
      .mockResolvedValueOnce({ kind: "ok", data: { items: ["a"], next: "2" } })
      .mockReturnValueOnce(next.promise);
    const { result } = renderHook(() => usePages("list", load, pageOf));
    await waitFor(() => expect(result.current.status).toBe("ready"));
    act(() => {
      result.current.more();
      result.current.more();
    });
    expect(load).toHaveBeenCalledTimes(2);
    expect(result.current.loadingMore).toBe(true);
    await act(async () => next.resolve({ kind: "ok", data: { items: ["b"], next: null } }));
    expect(result.current.items).toEqual(["a", "b"]);
  });

  it("starts again for another filter and keeps the old list until the new one is there", async () => {
    const second = deferred<Fetched<Listed>>();
    const load = vi
      .fn<(cursor: string | null) => Promise<Fetched<Listed>>>()
      .mockResolvedValueOnce({ kind: "ok", data: { items: ["a"], next: null } })
      .mockReturnValueOnce(second.promise);
    const { result, rerender } = renderHook(({ key }) => usePages(key, load, pageOf), {
      initialProps: { key: "one" },
    });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    rerender({ key: "two" });
    await waitFor(() => expect(result.current.status).toBe("loading"));
    expect(result.current.items).toEqual(["a"]);
    await act(async () => second.resolve({ kind: "ok", data: { items: ["z"], next: null } }));
    expect(result.current.items).toEqual(["z"]);
  });

  it("names the failure and reads again on retry", async () => {
    const load = vi
      .fn<(cursor: string | null) => Promise<Fetched<Listed>>>()
      .mockResolvedValueOnce({ kind: "not-configured" })
      .mockResolvedValueOnce({ kind: "ok", data: { items: ["a"], next: null } });
    const { result } = renderHook(() => usePages("list", load, pageOf));
    await waitFor(() => expect(result.current.failure).toBe("not-configured"));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.items).toEqual(["a"]));
  });
});

describe("pinnedInstant", () => {
  it("is read only in development and probe runs", () => {
    const search = "?lineAt=2026-11-07T15:10:00Z";
    expect(pinnedInstant(search, true)).toBe(Date.parse("2026-11-07T15:10:00Z"));
    expect(pinnedInstant(search, false)).toBeNull();
    expect(pinnedInstant(`${search}&probe=1`, false)).toBe(Date.parse("2026-11-07T15:10:00Z"));
    expect(pinnedInstant("?lineAt=soon", true)).toBeNull();
    expect(pinnedInstant("", true)).toBeNull();
  });
});
