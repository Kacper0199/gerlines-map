// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initialState, useAppStore } from "../state/store.ts";
import { usePlannerStore } from "./planner-store.ts";
import { useJourneyRenewal } from "./use-journey-renewal.ts";

const START = Date.parse("2026-11-13T16:00:00Z");
const initial = usePlannerStore.getState();
const showMinute = (minute: number) =>
  act(() =>
    useAppStore.setState(({ status }) => ({
      status: { ...status, dataTimeMs: START + minute * 60_000 },
    })),
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  useAppStore.setState(initialState());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  usePlannerStore.setState(initial, true);
});

it("renews once in 60 seconds in fast playback, and never while the minute stands still", async () => {
  const renew = vi.fn(async () => undefined);
  usePlannerStore.setState({ renew });
  await showMinute(0);
  renderHook(() => useJourneyRenewal(true));
  act(() => vi.advanceTimersByTime(300_000));
  expect(renew).not.toHaveBeenCalled();
  for (let second = 1; second <= 120; second += 1) {
    await showMinute(second);
    act(() => vi.advanceTimersByTime(1_000));
  }
  expect(renew.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(renew.mock.calls.length).toBeLessThanOrEqual(3);
});
