import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.ts";
import { Memo } from "./boards/timetable.ts";
import type { ReliabilitySource } from "./journeys/reliability.ts";
import { registerJourneyRoutes } from "./journeys/routes.ts";
import { fixedWindowLimiter } from "./search/rate-limit.ts";
import { StatsCache } from "./stats/cache.ts";
import { throttledLog } from "./throttled-log.ts";

/** The world's clock starts again at 14:00Z from 18:00Z while the process goes on. */
describe("a world clock that jumps back by hours", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "performance"], now: Date.parse("2026-11-13T18:00:00Z") });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const restart = (elapsedMs: number) => {
    vi.advanceTimersByTime(elapsedMs);
    vi.setSystemTime(Date.parse("2026-11-13T14:00:00Z"));
  };

  it("gives a client its budget back after the window", () => {
    const limiter = fixedWindowLimiter({ limit: 1, windowMs: 60_000 });
    limiter.hit("a");
    expect(limiter.hit("a").allowed).toBe(false);
    restart(61_000);
    expect(limiter.hit("a").allowed).toBe(true);
  });

  it("drops a window that lies in the future of the clock it was given", () => {
    const limiter = fixedWindowLimiter({ limit: 1, windowMs: 60_000, now: () => Date.now() });
    limiter.hit("a");
    restart(0);
    expect(limiter.hit("a").allowed).toBe(true);
  });

  it("reads a held value again when its time is over", async () => {
    const memo = new Memo<number>(4);
    const cache = new StatsCache();
    const load = vi.fn(async () => 1);
    await memo.get("k", 60_000, load);
    await cache.read("k", 60_000, load);
    restart(61_000);
    expect(memo.holds(() => true)).toBe(false);
    expect(cache.holds("k")).toBe(false);
  });

  it("writes the next failure to the log", () => {
    const lines: string[] = [];
    const log = throttledLog((line) => lines.push(line));
    log("one");
    restart(61_000);
    log("two");
    expect(lines).toEqual(["one", "two"]);
  });

  it("serves every route of the app again a minute later", async () => {
    const app = createApp({ logger: { error: () => undefined } });
    const paths = [
      "/api/v1/stats/today",
      "/api/v1/status",
      "/api/v1/search?q=K",
      "/api/v1/lines",
      "/api/v1/warnings",
      "/api/v1/journeys?from=x&to=y",
      "/api/v1/journeys/reliability?train=hsr~1",
    ];
    for (const path of paths) {
      let status = 0;
      for (let call = 0; call < 2_000 && status !== 429; call += 1) {
        status = (await app.request(path)).status;
      }
      expect([path, status]).toEqual([path, 429]);
    }
    restart(61_000);
    for (const path of paths) {
      expect([path, (await app.request(path)).status === 429]).toEqual([path, false]);
    }
  });
  it("measures the journey budgets and failure lines in elapsed time, not on the world's clock", async () => {
    let elapsed = 0;
    const lines: string[] = [];
    const app = new Hono();
    registerJourneyRoutes(app, {
      router: undefined,
      logger: { error: (line) => lines.push(line) },
      now: () => Date.parse("2026-11-13T16:00:00Z"),
      elapsed: () => elapsed,
      peerAddress: () => "192.0.2.1",
      reliability: { train: () => Promise.reject(new Error("down")) } satisfies ReliabilitySource,
    });
    const paths = ["/api/v1/journeys", "/api/v1/journeys/reliability?train=hsr~1"];
    for (const path of paths) {
      let status = 0;
      for (let call = 0; call < 2_000 && status !== 429; call += 1) {
        status = (await app.request(path)).status;
      }
      expect([path, status]).toEqual([path, 429]);
    }
    expect(lines).toHaveLength(1);
    elapsed = 61_000;
    for (const path of paths) {
      expect([path, (await app.request(path)).status === 429]).toEqual([path, false]);
    }
    expect(lines).toHaveLength(2);
  });
});
