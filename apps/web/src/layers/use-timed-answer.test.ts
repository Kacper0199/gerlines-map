// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RETRY_MS, useTimedAnswer } from "./use-timed-answer.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const settle = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("useTimedAnswer", () => {
  it.each(["{}", "null", "[]", '{"stations":null}', "", "<html>"])(
    "reports the body %j as an error and recovers by itself",
    async (body) => {
      const fetch = vi.fn(async () => new Response(body));
      vi.stubGlobal("fetch", fetch);
      const { result } = renderHook(() =>
        useTimedAnswer<{ stations: readonly string[] }>("/stations", ["stations"]),
      );
      await settle(10);
      expect(result.current).toMatchObject({ phase: "error", answer: null });
      fetch.mockImplementation(async () => new Response('{"stations":["Köln"]}'));
      await settle(RETRY_MS - 100);
      expect(fetch).toHaveBeenCalledTimes(1);
      await settle(200);
      await settle(1_000);
      expect(result.current).toMatchObject({ phase: "ready", answer: { stations: ["Köln"] } });
    },
  );

  it("hands a 404 to its reader once and does not ask again, where a reader wants that", async () => {
    const fetch = vi.fn(async () => new Response("{}", { status: 404 }));
    vi.stubGlobal("fetch", fetch);
    const missing = vi.fn();
    const { result } = renderHook(() =>
      useTimedAnswer<{ stations: readonly string[] }>("/stations", ["stations"], { missing }),
    );
    await settle(10);
    expect(result.current).toMatchObject({ phase: "error", answer: null });
    expect(missing).toHaveBeenCalledWith("/stations");
    await settle(RETRY_MS * 2);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
