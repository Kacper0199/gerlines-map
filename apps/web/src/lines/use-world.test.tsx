// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { berlinDayOf, holdAt, useHeldAt, useThrottled, type WorldMinute } from "./use-world.ts";

vi.mock("./world-clock.ts", () => ({
  worldClock: { observe: () => undefined, read: () => null },
  clockPinned: false,
  followMapClock: () => undefined,
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const MINUTE = 60_000;
const at = (minutes: number) =>
  new Date(Date.parse("2026-11-13T16:00:00Z") + minutes * MINUTE).toISOString();

describe("holdAt", () => {
  it("keeps the instant a filter was first read at while the clock runs on", () => {
    const first = holdAt(null, "a", at(0), 10 * MINUTE);
    expect(first.at).toBe(at(0));
    expect(holdAt(first, "a", at(1), 10 * MINUTE)).toBe(first);
    expect(holdAt(first, "a", at(10), 10 * MINUTE)).toBe(first);
  });

  it("takes the instant of the map when the filter changes", () => {
    const first = holdAt(null, "a", at(0), 10 * MINUTE);
    expect(holdAt(first, "b", at(3), 10 * MINUTE)).toEqual({ filter: "b", at: at(3) });
  });

  it("follows the map once it is further away than the list may grow stale, back or forward", () => {
    const first = holdAt(null, "a", at(0), 10 * MINUTE);
    expect(holdAt(first, "a", at(11), 10 * MINUTE).at).toBe(at(11));
    expect(holdAt(first, "a", at(-90), 10 * MINUTE).at).toBe(at(-90));
    expect(holdAt(first, "a", at(600), Number.POSITIVE_INFINITY)).toBe(first);
  });

  it("takes the map's time as soon as it has one, and keeps it when the map loses it", () => {
    const waited = holdAt(null, "a", undefined, 10 * MINUTE);
    expect(waited.at).toBeUndefined();
    expect(holdAt(waited, "a", undefined, 10 * MINUTE)).toBe(waited);
    const told = holdAt(waited, "a", at(0), 10 * MINUTE);
    expect(told.at).toBe(at(0));
    expect(holdAt(told, "a", undefined, 10 * MINUTE)).toBe(told);
  });
});

describe("useHeldAt", () => {
  it("gives one instant to a list for as long as its filter stays", () => {
    const { result, rerender } = renderHook(
      ({ world, filter }: { world: WorldMinute; filter: string }) =>
        useHeldAt(world, filter, 10 * MINUTE),
      { initialProps: { world: { ready: false, at: undefined } as WorldMinute, filter: "a" } },
    );
    expect(result.current).toBeUndefined();
    rerender({ world: { ready: true, at: at(0) }, filter: "a" });
    expect(result.current).toBe(at(0));
    for (let minute = 1; minute <= 5; minute += 1) {
      rerender({ world: { ready: true, at: at(minute) }, filter: "a" });
    }
    expect(result.current).toBe(at(0));
    rerender({ world: { ready: true, at: at(6) }, filter: "b" });
    expect(result.current).toBe(at(6));
  });
});

describe("useThrottled", () => {
  it("follows a minute that changes every second at most once per pause, ending on the latest", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ value }) => useThrottled(value, 2500), {
      initialProps: { value: at(0) as string | undefined },
    });
    expect(result.current).toBe(at(0));
    rerender({ value: at(1) });
    act(() => void vi.advanceTimersByTime(0));
    expect(result.current).toBe(at(1));
    const seen = new Set<string | undefined>();
    for (let minute = 2; minute <= 11; minute += 1) {
      rerender({ value: at(minute) });
      act(() => void vi.advanceTimersByTime(1000));
      seen.add(result.current);
    }
    expect(seen.size).toBeLessThanOrEqual(5);
    act(() => void vi.advanceTimersByTime(2500));
    expect(result.current).toBe(at(11));
  });
});

describe("berlinDayOf", () => {
  it("names the Berlin date, also in the hour after midnight that UTC still counts to the day before", () => {
    expect(berlinDayOf("2026-11-13T22:59:00.000Z")).toBe("2026-11-13");
    expect(berlinDayOf("2026-11-13T23:30:00.000Z")).toBe("2026-11-14");
    expect(berlinDayOf("2026-07-01T22:30:00.000Z")).toBe("2026-07-02");
    expect(berlinDayOf(undefined)).toBeUndefined();
  });
});
