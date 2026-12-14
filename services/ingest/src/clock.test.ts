import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { systemClock, WALL_CLOCK_STEP_MS } from "./clock.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SLEEP_START = Date.parse("2030-03-04T08:00:00Z");
const SLEEP_END = Date.parse("2030-03-04T12:19:07Z");

function settled(wait: Promise<void>): () => boolean {
  let done = false;
  void wait.then(() => {
    done = true;
  });
  return () => done;
}

beforeEach(() => {
  vi.useFakeTimers({
    now: SLEEP_START - 10 * MINUTE,
    toFake: ["setTimeout", "clearTimeout", "Date", "performance"],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("systemClock.sleep follows the wall clock", () => {
  it("ends a one-hour wait within 15 s of a wake four hours later, where a single timer would sleep on", async () => {
    expect(WALL_CLOCK_STEP_MS).toBeLessThanOrEqual(15_000);
    const done = settled(systemClock.sleep(HOUR));
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(done()).toBe(false);
    vi.setSystemTime(SLEEP_END);
    expect(performance.now()).toBe(10 * MINUTE);
    await vi.advanceTimersByTimeAsync(WALL_CLOCK_STEP_MS - 1);
    const firedBy = Date.now();
    await vi.advanceTimersByTimeAsync(1);
    expect(done()).toBe(true);
    expect(firedBy - SLEEP_END).toBeLessThan(15_000);
  });

  it("ends a wait whose target the wake did not reach at the target, not a step later", async () => {
    const start = Date.now();
    const done = settled(systemClock.sleep(6 * HOUR));
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    vi.setSystemTime(SLEEP_END);
    const left = start + 6 * HOUR - Date.now();
    await vi.advanceTimersByTimeAsync(left - 1);
    expect(done()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done()).toBe(true);
    expect(Date.now()).toBe(start + 6 * HOUR);
  });

  it("lasts exactly its length when the clock does not jump", async () => {
    for (const ms of [1, 999, 15_000, 15_001, 61_234, 3 * HOUR + 7]) {
      const done = settled(systemClock.sleep(ms));
      await vi.advanceTimersByTimeAsync(ms - 1);
      expect(done(), `${ms} ms`).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(done(), `${ms} ms`).toBe(true);
    }
  });

  it("never lasts longer than its length when the wall clock steps back", async () => {
    const done = settled(systemClock.sleep(HOUR));
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    vi.setSystemTime(Date.now() - 2 * HOUR);
    await vi.advanceTimersByTimeAsync(50 * MINUTE - 1);
    expect(done()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done()).toBe(true);
  });

  it("ends at once on abort, also between two steps, and leaves no timer behind", async () => {
    const controller = new AbortController();
    const done = settled(systemClock.sleep(HOUR, controller.signal));
    await vi.advanceTimersByTimeAsync(WALL_CLOCK_STEP_MS + 3);
    expect(done()).toBe(false);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(done()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("resolves at once for no wait, a negative one, or an aborted signal", async () => {
    const aborted = AbortSignal.abort();
    for (const wait of [
      systemClock.sleep(0),
      systemClock.sleep(-5),
      systemClock.sleep(Number.NaN),
      systemClock.sleep(HOUR, aborted),
    ]) {
      const done = settled(wait);
      await vi.advanceTimersByTimeAsync(0);
      expect(done()).toBe(true);
    }
    expect(vi.getTimerCount()).toBe(0);
  });
});
