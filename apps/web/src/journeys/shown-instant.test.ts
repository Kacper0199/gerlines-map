import { afterEach, describe, expect, it, vi } from "vitest";
import { initialState, useAppStore } from "../state/store.ts";
import { SHOWN_WAIT_MS, untilMapShown } from "./shown-instant.ts";

afterEach(() => {
  vi.useRealTimers();
  useAppStore.setState(initialState());
});

function settled(promise: Promise<void>): () => boolean {
  let done = false;
  void promise.then(() => {
    done = true;
  });
  return () => done;
}

describe("untilMapShown", () => {
  it("settles at once when the map already shows an instant", async () => {
    useAppStore.setState({
      status: { ...initialState().status, dataTimeMs: Date.parse("2026-11-13T16:00:00Z") },
    });
    await expect(untilMapShown()).resolves.toBeUndefined();
  });

  it("waits for the first instant of the map", async () => {
    const done = settled(untilMapShown());
    await Promise.resolve();
    expect(done()).toBe(false);
    useAppStore.setState({
      status: { ...initialState().status, dataTimeMs: Date.parse("2026-11-13T16:00:00Z") },
    });
    await Promise.resolve();
    expect(done()).toBe(true);
  });

  it("gives up after a while, so a map that never loads does not hold the search for good", async () => {
    vi.useFakeTimers();
    const done = settled(untilMapShown());
    await vi.advanceTimersByTimeAsync(SHOWN_WAIT_MS - 1);
    expect(done()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done()).toBe(true);
  });
});
