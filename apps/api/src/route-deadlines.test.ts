import { type Context, Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.ts";
import {
  RELIABILITY_ROUTE_DEADLINE_MS,
  RELIABILITY_SORT_DEADLINE_MS,
} from "./journeys/reliability.ts";
import { REALTIME_DEADLINE_MS } from "./journeys/routes.ts";
import { FILL_BUDGET_MS } from "./journeys/service.ts";
import { REACH_TURN_WAIT_MS } from "./reach/turns.ts";
import { ROUTE_DEADLINES, type RouteDeadline, routeDeadlines } from "./route-deadlines.ts";
import { PLAN_TIMEOUT_MS, REACH_TIMEOUT_MS } from "./router/motis.ts";
import { STATS_STATEMENT_TIMEOUT_MS } from "./stats/config.ts";
import { readGate, STATS_READ_QUERIES, STATS_READS_MAX } from "./stats/reads.ts";
import type { StatsService } from "./stats/service.ts";
import type { StatusService } from "./status/service.ts";

/** The longest any route may make a client wait. */
const CEILING_MS = 60_000;

const routesOf = (app: Hono) =>
  app.routes
    .filter(({ method }) => method !== "ALL")
    .map(({ method, path }) => `${method} ${path}`);

/** The routes of `app` the table gives no deadline, and the entries of the table that name no route of `app`. */
function unmatched(app: Hono, table: Readonly<Record<string, RouteDeadline>>) {
  const routes = routesOf(app);
  return {
    withoutDeadline: routes.filter((route) => table[route] === undefined),
    withoutRoute: Object.keys(table).filter((route) => !routes.includes(route)),
  };
}

const quiet = { error: () => undefined };
const deadlineOf = (route: string) => ROUTE_DEADLINES[route] ?? { deadlineMs: 0, retryAfterS: 0 };

describe("the route registry", () => {
  it("lists every route of the API with its deadline, and no route that does not exist", () => {
    const app = createApp({ logger: quiet });
    expect(routesOf(app).length).toBeGreaterThan(40);
    expect(unmatched(app, ROUTE_DEADLINES)).toEqual({ withoutDeadline: [], withoutRoute: [] });
  });

  it("names a route registered without a deadline", () => {
    const app = createApp({ logger: quiet });
    app.get("/api/v1/unlisted", (context) => context.json({}));
    expect(unmatched(app, ROUTE_DEADLINES).withoutDeadline).toEqual(["GET /api/v1/unlisted"]);
  });

  it("resolves the entry of every route from a request to a concrete path, also for HEAD", async () => {
    const seen: string[] = [];
    const app = createApp({
      logger: quiet,
      routeDeadlines: { observe: (route) => seen.push(route) },
    });
    for (const route of Object.keys(ROUTE_DEADLINES)) {
      const [method = "", path = ""] = route.split(" ");
      const concrete = path.replace(/:[a-z]+/gi, "x1");
      seen.length = 0;
      await app.request(concrete, { method });
      expect.soft(seen, route).toEqual([route]);
      seen.length = 0;
      await app.request(concrete, { method: "HEAD" });
      expect.soft(seen, `HEAD of ${route}`).toEqual([route]);
    }
  });

  it("gives every route a whole number of milliseconds of at most a minute", () => {
    for (const [route, { deadlineMs, retryAfterS }] of Object.entries(ROUTE_DEADLINES)) {
      expect.soft(Number.isInteger(deadlineMs) && deadlineMs > 0, route).toBe(true);
      expect.soft(deadlineMs, route).toBeLessThanOrEqual(CEILING_MS);
      expect.soft(Number.isInteger(retryAfterS) && retryAfterS >= 5, route).toBe(true);
    }
  });

  it("leaves each route its own deadlines and waits, so the backstop never cuts an answer it bounds itself", () => {
    expect(deadlineOf("GET /api/v1/journeys/reliability").deadlineMs).toBeGreaterThan(
      RELIABILITY_ROUTE_DEADLINE_MS,
    );
    expect(deadlineOf("GET /api/v1/reach").deadlineMs).toBeGreaterThan(
      REACH_TURN_WAIT_MS + REACH_TIMEOUT_MS,
    );
    expect(deadlineOf("GET /api/v1/journeys").deadlineMs).toBeGreaterThan(
      PLAN_TIMEOUT_MS + FILL_BUDGET_MS + RELIABILITY_SORT_DEADLINE_MS + REALTIME_DEADLINE_MS,
    );
  });

  it("asks a client to come back no sooner than the longest single wait a late route may still hold", () => {
    expect(deadlineOf("GET /api/v1/reach").retryAfterS * 1000).toBeGreaterThanOrEqual(
      REACH_TURN_WAIT_MS,
    );
    expect(deadlineOf("GET /api/v1/journeys").retryAfterS * 1000).toBeGreaterThanOrEqual(
      PLAN_TIMEOUT_MS,
    );
    expect(deadlineOf("GET /api/v1/stats/today").retryAfterS * 1000).toBeGreaterThanOrEqual(
      STATS_STATEMENT_TIMEOUT_MS,
    );
  });
});

describe("a route past its deadline", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const STATUS = "GET /api/v1/status";

  function hangingStatus() {
    const lines: string[] = [];
    let ended = false;
    const status: Pick<StatusService, "status"> = {
      status: () =>
        new Promise((_, reject) =>
          setTimeout(() => {
            ended = true;
            reject(new Error("never answers in time"));
          }, 10 * CEILING_MS),
        ),
    };
    const app = createApp({
      status,
      logger: { error: (line) => void lines.push(line) },
      elapsed: () => Date.now(),
      peerAddress: () => "192.0.2.1",
    });
    return { app, lines, ended: () => ended };
  }

  function answerOf(pending: Response | Promise<Response>) {
    const held: { response: Response | null } = { response: null };
    void Promise.resolve(pending).then((answer) => {
      held.response = answer;
    });
    return held;
  }

  for (const method of ["GET", "HEAD"]) {
    it(`is answered 503 deadline_passed with Retry-After at its deadline, not before, and logged once (${method})`, async () => {
      const { deadlineMs, retryAfterS } = deadlineOf(STATUS);
      const { app, lines, ended } = hangingStatus();
      const held = answerOf(app.request("/api/v1/status", { method }));
      await vi.advanceTimersByTimeAsync(deadlineMs - 1);
      expect(held.response).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      const late = held.response as Response | null;
      expect(late?.status).toBe(503);
      expect(late?.headers.get("Retry-After")).toBe(String(retryAfterS));
      expect(late?.headers.get("Cache-Control")).toBe("no-store");
      expect(late?.headers.get("X-Content-Type-Options")).toBe("nosniff");
      if (method === "GET") expect(await late?.json()).toEqual({ error: "deadline_passed" });
      expect(lines).toEqual([`${STATUS} passed its deadline of ${deadlineMs} ms`]);
      await vi.advanceTimersByTimeAsync(10 * CEILING_MS);
      expect(ended()).toBe(true);
    });
  }

  it("aborts the request's signal at the deadline, so a route can stop its work", async () => {
    const app = new Hono();
    app.use(
      "*",
      routeDeadlines({
        deadlines: { "GET /work": { deadlineMs: 100, retryAfterS: 5 } },
        logger: quiet,
        elapsed: Date.now,
      }),
    );
    let stoppedAt: number | null = null;
    app.get("/work", (context) => {
      const began = Date.now();
      return new Promise<Response>((done) =>
        context.req.raw.signal.addEventListener("abort", () => {
          stoppedAt = Date.now() - began;
          done(context.json({}));
        }),
      );
    });
    const held = answerOf(app.request("/work"));
    await vi.advanceTimersByTimeAsync(100);
    expect(held.response?.status).toBe(503);
    await vi.advanceTimersByTimeAsync(1);
    expect(stoppedAt).toBeGreaterThanOrEqual(100);
    expect(stoppedAt).toBeLessThanOrEqual(101);
  });

  it("logs no unhandled error for a route that throws after its deadline", async () => {
    const lines: string[] = [];
    const app = createApp({
      logger: { error: (line) => void lines.push(line) },
      elapsed: () => Date.now(),
      routeDeadlines: {
        deadlines: { "GET /api/v1/throws-late": { deadlineMs: 100, retryAfterS: 5 } },
      },
    });
    app.get(
      "/api/v1/throws-late",
      () => new Promise<Response>((_, reject) => setTimeout(() => reject(new Error("late")), 200)),
    );
    const held = answerOf(app.request("/api/v1/throws-late"));
    await vi.advanceTimersByTimeAsync(300);
    expect(held.response?.status).toBe(503);
    expect(lines).toEqual(["GET /api/v1/throws-late passed its deadline of 100 ms"]);
  });

  it("takes a statistics read out of the line of the statistics reads at the deadline", async () => {
    const reads = readGate(STATS_READS_MAX, { waitMs: 10 * CEILING_MS });
    expect(await reads.enter(STATS_READS_MAX)).toBe(true);
    let started = false;
    const stats = {
      network: (_range: unknown, options: { gate: <T>(work: () => Promise<T>) => Promise<T> }) =>
        options.gate(() => {
          started = true;
          return new Promise(() => undefined);
        }),
    } as unknown as StatsService;
    const app = createApp({
      stats,
      statsReads: reads,
      logger: quiet,
      elapsed: () => Date.now(),
      peerAddress: () => "192.0.2.1",
    });
    const { deadlineMs } = deadlineOf("GET /api/v1/stats/today");
    const held = answerOf(app.request("/api/v1/stats/today"));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.waiting()).toBe(1);
    await vi.advanceTimersByTimeAsync(deadlineMs);
    expect(held.response?.status).toBe(503);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads.waiting()).toBe(0);
    reads.leave(STATS_READS_MAX);
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toBe(false);
    expect(STATS_READ_QUERIES.network).toBe(STATS_READS_MAX);
  });

  it("keeps a queued statistics read for a request that still waits when another sharing it goes away", async () => {
    const reads = readGate(STATS_READS_MAX, { waitMs: 10 * CEILING_MS });
    expect(await reads.enter(STATS_READS_MAX)).toBe(true);
    let started = 0;
    const stats = {
      network: (_range: unknown, options: { gate: <T>(work: () => Promise<T>) => Promise<T> }) =>
        options.gate(async () => {
          started += 1;
          return { kind: "network" };
        }),
    } as unknown as StatsService;
    const app = createApp({
      stats,
      statsReads: reads,
      logger: quiet,
      elapsed: () => Date.now(),
      peerAddress: () => "192.0.2.1",
    });
    const gone = new AbortController();
    const first = answerOf(
      app.request(new Request("http://localhost/api/v1/stats/today", { signal: gone.signal })),
    );
    const second = answerOf(app.request("/api/v1/stats/today"));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.waiting()).toBe(1);
    gone.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.waiting()).toBe(1);
    reads.leave(STATS_READS_MAX);
    await vi.advanceTimersByTimeAsync(0);
    expect(second.response?.status).toBe(200);
    expect(first.response?.status).toBe(200);
    expect(started).toBe(1);
  });

  it("leaves an answer in time as it is, and a route without an entry alone", async () => {
    const app = new Hono();
    app.use(
      "*",
      routeDeadlines({
        deadlines: { "GET /slow": { deadlineMs: 100, retryAfterS: 5 } },
        logger: quiet,
        elapsed: Date.now,
      }),
    );
    const wait = (ms: number) => (context: Context) =>
      new Promise<Response>((done) => setTimeout(() => done(context.json({ ms })), ms));
    app.get("/slow", wait(99));
    app.get("/free", wait(1_000));
    const slow = app.request("/slow");
    const free = app.request("/free");
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await slow).status).toBe(200);
    expect(await (await free).json()).toEqual({ ms: 1_000 });
  });
});
