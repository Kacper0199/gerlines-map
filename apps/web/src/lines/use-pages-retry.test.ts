// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Fetched } from "./lines-client.ts";
import { usePages } from "./use-pages.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("usePages", () => {
  it("loads the list by itself once the service answers again", async () => {
    const answers: Fetched<readonly string[]>[] = [
      { kind: "unavailable" },
      { kind: "ok", data: ["RE1"] },
    ];
    const load = vi.fn(async () => answers.shift() as Fetched<readonly string[]>);
    const { result } = renderHook(() =>
      usePages("all", load, (items) => ({ items, nextCursor: null })),
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.status).toBe("failed");
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.items).toEqual(["RE1"]);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
