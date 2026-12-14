import { JOURNEY_RELIABILITY_PATH } from "@gerlines/schema/journeys";
import type { StatsTrain } from "@gerlines/schema/stats";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STATS_STATEMENT_TIMEOUT_MS } from "../stats/config.ts";
import { READ_WAIT_MS, STATS_READ_QUERIES } from "../stats/reads.ts";
import {
  RELIABILITY_ROUTE_DEADLINE_MS,
  RELIABILITY_SORT_DEADLINE_MS,
  type ReadGate,
  type ReliabilitySource,
  readGate,
  reliabilityCache,
  trainReliability,
  trainReliabilityWithin,
} from "./reliability.ts";
import { registerJourneyRoutes } from "./routes.ts";

const NOW = Date.parse("2026-11-08T09:00:00Z");
const keys = ["597", "598"].map((number) => ({ category: "hsr", number, operator: null }) as const);

function trainOf(number: string): StatsTrain {
  return {
    kind: "train",
    period: { from: "2026-10-10", to: "2026-11-08", days: 30 },
    freshness: { refreshedAt: null, maxLagMinutes: 40, note: "lag" },
    generatedAt: new Date(NOW).toISOString(),
    number,
    operatorId: null,
    groups: [],
  };
}

/** A statistics source whose every statement runs until the statistics statement timeout cancels it. */
function slowSource() {
  const started: string[] = [];
  const source: ReliabilitySource = {
    train: (number) => {
      started.push(number);
      return new Promise<StatsTrain>((_, reject) =>
        setTimeout(() => reject(new Error("statement timeout")), STATS_STATEMENT_TIMEOUT_MS),
      );
    },
  };
  return { started, source };
}

describe("a punctuality read for sort=mostReliable and its statistics slots", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("answers at the deadline and gives the running read's slots back when its statement ends", async () => {
    const { started, source } = slowSource();
    const reads = readGate(undefined, { waitMs: READ_WAIT_MS });
    let answered: unknown = null;
    void trainReliabilityWithin(keys, {
      source,
      now: () => NOW,
      reads,
      deadlineMs: RELIABILITY_SORT_DEADLINE_MS,
      clock: () => Date.now(),
    }).then((trains) => {
      answered = trains;
    });
    await vi.advanceTimersByTimeAsync(RELIABILITY_SORT_DEADLINE_MS);
    expect(answered).toEqual([]);
    expect(started).toEqual(["597"]);
    expect(reads.inFlight()).toBe(STATS_READ_QUERIES.train);
    await vi.advanceTimersByTimeAsync(STATS_STATEMENT_TIMEOUT_MS - RELIABILITY_SORT_DEADLINE_MS);
    expect(reads.inFlight()).toBe(0);
    expect(started).toEqual(["597"]);
  });

  it("leaves the line of the statistics reads at the deadline and never starts the read", async () => {
    const { started, source } = slowSource();
    const reads = readGate(STATS_READ_QUERIES.train, { waitMs: READ_WAIT_MS });
    expect(await reads.enter(STATS_READ_QUERIES.train)).toBe(true);
    let answered: unknown = null;
    void trainReliabilityWithin(keys, {
      source,
      now: () => NOW,
      reads,
      deadlineMs: RELIABILITY_SORT_DEADLINE_MS,
      clock: () => Date.now(),
    }).then((trains) => {
      answered = trains;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.waiting()).toBe(1);
    await vi.advanceTimersByTimeAsync(RELIABILITY_SORT_DEADLINE_MS);
    expect(answered).toEqual([]);
    expect(reads.waiting()).toBe(0);
    reads.leave(STATS_READ_QUERIES.train);
    await vi.advanceTimersByTimeAsync(READ_WAIT_MS);
    expect(started).toEqual([]);
    expect(reads.inFlight()).toBe(0);
  });

  it("leaves the line at once when the client goes away", async () => {
    const { started, source } = slowSource();
    const reads = readGate(STATS_READ_QUERIES.train, { waitMs: READ_WAIT_MS });
    expect(await reads.enter(STATS_READ_QUERIES.train)).toBe(true);
    const caller = new AbortController();
    void trainReliabilityWithin(keys, {
      source,
      now: () => NOW,
      reads,
      deadlineMs: RELIABILITY_SORT_DEADLINE_MS,
      signal: caller.signal,
      clock: () => Date.now(),
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(reads.waiting()).toBe(1);
    caller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.waiting()).toBe(0);
    reads.leave(STATS_READ_QUERIES.train);
    await vi.advanceTimersByTimeAsync(READ_WAIT_MS);
    expect(started).toEqual([]);
  });

  it("keeps a queued read that another answer still waits for when the first one gives up", async () => {
    const started: string[] = [];
    const source: ReliabilitySource = {
      train: async (number) => {
        started.push(number);
        return trainOf(number);
      },
    };
    const reads = readGate(STATS_READ_QUERIES.train, { waitMs: 60_000 });
    expect(await reads.enter(STATS_READ_QUERIES.train)).toBe(true);
    const cache = reliabilityCache(() => Date.now());
    const one = [keys[0] ?? keys[1]].filter((key) => key !== undefined);
    const sorting = trainReliabilityWithin(one, {
      source,
      now: () => NOW,
      cache,
      reads,
      deadlineMs: RELIABILITY_SORT_DEADLINE_MS,
      clock: () => Date.now(),
    });
    let route: unknown = null;
    void trainReliability(one, {
      source,
      now: () => NOW,
      cache,
      reads,
      deadlineMs: RELIABILITY_ROUTE_DEADLINE_MS,
    }).then(
      (answer) => {
        route = answer.trains;
      },
      (error: unknown) => {
        route = error;
      },
    );
    await vi.advanceTimersByTimeAsync(RELIABILITY_SORT_DEADLINE_MS);
    expect(await sorting).toEqual([]);
    expect(reads.waiting()).toBe(1);
    await vi.advanceTimersByTimeAsync(3_000);
    reads.leave(STATS_READ_QUERIES.train);
    await vi.advanceTimersByTimeAsync(0);
    expect(route).toEqual([expect.objectContaining({ number: "597", status: "missing" })]);
    expect(started).toEqual(["597"]);
  });

  it("drops a queued read once every answer waiting for it has given up", async () => {
    const { started, source } = slowSource();
    const reads = readGate(STATS_READ_QUERIES.train, { waitMs: 60_000 });
    expect(await reads.enter(STATS_READ_QUERIES.train)).toBe(true);
    const cache = reliabilityCache(() => Date.now());
    const context = { source, now: () => NOW, cache, reads, clock: () => Date.now() };
    void trainReliabilityWithin(keys, { ...context, deadlineMs: 1_000 });
    void trainReliabilityWithin(keys, { ...context, deadlineMs: RELIABILITY_SORT_DEADLINE_MS });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reads.waiting()).toBe(1);
    await vi.advanceTimersByTimeAsync(RELIABILITY_SORT_DEADLINE_MS);
    expect(reads.waiting()).toBe(0);
    reads.leave(STATS_READ_QUERIES.train);
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual([]);
  });

  it("still answers a train read in time from a source that answers", async () => {
    const reads = readGate(undefined, { waitMs: READ_WAIT_MS });
    const source: ReliabilitySource = { train: async (number) => trainOf(number) };
    const trains = await trainReliabilityWithin(keys, {
      source,
      now: () => NOW,
      reads,
      deadlineMs: RELIABILITY_SORT_DEADLINE_MS,
      clock: () => Date.now(),
    });
    expect(trains.map((train) => train.status)).toEqual(["missing", "missing"]);
    expect(reads.inFlight()).toBe(0);
  });
});

describe("GET /journeys/reliability and its deadline", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** A statistics source whose statements never answer: only the route's own deadline can end the request. */
  function hangingSource() {
    const started: string[] = [];
    const source: ReliabilitySource = {
      train: (number) => {
        started.push(number);
        return new Promise<StatsTrain>(() => undefined);
      },
    };
    return { started, source };
  }

  function appWith(source: ReliabilitySource, reads: ReadGate) {
    const lines: string[] = [];
    const app = new Hono();
    registerJourneyRoutes(app, {
      router: undefined,
      reliability: source,
      reliabilityReads: reads,
      logger: { error: (line) => void lines.push(line) },
      now: () => NOW,
      elapsed: () => Date.now(),
      peerAddress: () => "192.0.2.1",
    });
    return { app, lines };
  }

  const url = `${JOURNEY_RELIABILITY_PATH}?train=hsr~597&train=hsr~598`;

  it("answers 503 with Retry-After at its deadline, never later, without a log line", async () => {
    const { started, source } = hangingSource();
    const reads = readGate(undefined, { waitMs: READ_WAIT_MS });
    const { app, lines } = appWith(source, reads);
    let response: Response | null = null;
    void Promise.resolve(app.request(url)).then((answer) => {
      response = answer;
    });
    await vi.advanceTimersByTimeAsync(RELIABILITY_ROUTE_DEADLINE_MS - 1);
    expect(response).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    const answered = response as Response | null;
    expect(answered?.status).toBe(503);
    expect(answered?.headers.get("Retry-After")).toBe("5");
    expect(answered?.headers.get("Cache-Control")).toBe("no-store");
    expect(await answered?.json()).toEqual({ error: "stats_unavailable" });
    expect(started).toEqual(["597"]);
    expect(lines).toEqual([]);
  });

  it("leaves the line at its deadline, so the read it waited for never starts", async () => {
    const { started, source } = hangingSource();
    const reads = readGate(STATS_READ_QUERIES.train, { waitMs: 60_000 });
    expect(await reads.enter(STATS_READ_QUERIES.train)).toBe(true);
    const { app } = appWith(source, reads);
    const pending = app.request(url);
    await vi.advanceTimersByTimeAsync(0);
    expect(reads.waiting()).toBe(1);
    await vi.advanceTimersByTimeAsync(RELIABILITY_ROUTE_DEADLINE_MS);
    expect((await pending).status).toBe(503);
    expect(reads.waiting()).toBe(0);
    reads.leave(STATS_READ_QUERIES.train);
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual([]);
    expect(reads.inFlight()).toBe(0);
  });

  it("stops waiting and leaves the line when the client goes away", async () => {
    const { started, source } = hangingSource();
    const reads = readGate(STATS_READ_QUERIES.train, { waitMs: 60_000 });
    expect(await reads.enter(STATS_READ_QUERIES.train)).toBe(true);
    const { app } = appWith(source, reads);
    const caller = new AbortController();
    const pending = app.request(new Request(`http://localhost${url}`, { signal: caller.signal }));
    await vi.advanceTimersByTimeAsync(10);
    expect(reads.waiting()).toBe(1);
    caller.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect((await pending).status).toBe(503);
    expect(reads.waiting()).toBe(0);
    reads.leave(STATS_READ_QUERIES.train);
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual([]);
  });

  it("is as long as the statistics let one statement run, and longer than the sorting deadline", () => {
    expect(RELIABILITY_ROUTE_DEADLINE_MS).toBe(STATS_STATEMENT_TIMEOUT_MS);
    expect(RELIABILITY_ROUTE_DEADLINE_MS).toBeGreaterThan(RELIABILITY_SORT_DEADLINE_MS);
  });
});
