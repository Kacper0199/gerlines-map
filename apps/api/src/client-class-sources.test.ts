import { JOURNEY_RELIABILITY_PATH } from "@gerlines/schema/journeys";
import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { type ClientClasses, clientClassesFromEnv } from "./client-limit.ts";
import { readGate } from "./stats/reads.ts";
import { StatsService, type StatsServiceOptions } from "./stats/service.ts";
import { GoldenReader } from "./stats/test-data.ts";

const KEY = "0123456789abcdef".repeat(4);
const NOW = Date.parse("2026-11-07T14:30:00Z");
const PATH = "/api/v1/stats/period?from=2026-10-01&to=2026-10-02";

function classes(): ClientClasses {
  const found = clientClassesFromEnv({ API_ASSISTANT_KEY: KEY });
  if (!found) throw new Error("no client classes");
  return found;
}

const browser = { headers: { "x-test-peer": "192.0.2.7" } };
const assistant = { headers: { "x-test-peer": "192.0.2.7", authorization: `Bearer ${KEY}` } };

/** A reader whose block takes `blockMs` to read, or never comes with `null`. */
function slowReader(blockMs: number | null): GoldenReader {
  const reader = new GoldenReader({});
  const own = reader.sources.bind(reader);
  Object.defineProperty(reader, "sources", {
    value: async (...args: Parameters<typeof own>) => {
      if (blockMs === null) return new Promise<never>(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, blockMs));
      return own(...args);
    },
  });
  return reader;
}

function appWith(reader: GoldenReader, options: StatsServiceOptions) {
  return createApp({
    logger: { error: () => undefined },
    now: () => NOW,
    clientClasses: classes(),
    peerAddress: (context) => context.req.header("x-test-peer") ?? "192.0.2.1",
    stats: new StatsService(reader, () => NOW, options),
  });
}

async function until(condition: () => boolean): Promise<void> {
  for (let tries = 0; !condition(); tries += 1) {
    if (tries > 500) throw new Error("condition not met");
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

describe("the assistant's statistics and their sources block", () => {
  it("waits the whole deadline for the block, where a browser waits its grace after the figures", async () => {
    const app = appWith(slowReader(150), { sourcesGraceMs: 10, sourcesDeadlineMs: 5_000 });
    const seen = await app.request(PATH, browser);
    expect(seen.headers.get("cache-control")).toBe("public, max-age=15");
    expect(await seen.json()).not.toHaveProperty("sources");
    const asked = await app.request(PATH, assistant);
    expect(asked.status).toBe(200);
    expect(((await asked.json()) as { sources: unknown[] }).sources).toHaveLength(2);
  });

  it("reads again rather than take an answer held without its block, which the next browser then gets", async () => {
    const reader = slowReader(150);
    const app = appWith(reader, { sourcesGraceMs: 10, sourcesDeadlineMs: 5_000 });
    await app.request(PATH, browser);
    await app.request(PATH, assistant);
    expect(reader.sourceCalls).toHaveLength(2);
    const after = await app.request(PATH, browser);
    expect(after.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(((await after.json()) as { sources: unknown[] }).sources).toHaveLength(2);
  });

  it("is refused, to try again, when even the whole deadline brings no block", async () => {
    const app = appWith(slowReader(null), { sourcesGraceMs: 10, sourcesDeadlineMs: 50 });
    const asked = await app.request(PATH, assistant);
    expect(asked.status).toBe(503);
    expect(asked.headers.get("retry-after")).toBe("5");
    expect(await asked.json()).toEqual({ error: "stats_unavailable" });
    expect((await app.request(PATH, browser)).status).toBe(200);
  });

  it("leaves the read gate to a browser's statistics while it waits for a cold block", async () => {
    const app = appWith(slowReader(null), { sourcesGraceMs: 10, sourcesDeadlineMs: 1_000 });
    const asked = app.request(PATH, assistant);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const seen: number[] = [];
    for (let number = 1; number <= 15; number += 1) {
      seen.push((await app.request(`/api/v1/stats/trains/${number}`, browser)).status);
    }
    expect(seen).toEqual(Array(15).fill(200));
    expect((await asked).status).toBe(503);
  });

  it("leaves the read gate to other statistics while a browser's answer waits its grace", async () => {
    const app = appWith(slowReader(null), { sourcesGraceMs: 500, sourcesDeadlineMs: 2_000 });
    const waiting = app.request(PATH, browser);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const other = await app.request("/api/v1/stats/lands/DE-BY", {
      headers: { "x-test-peer": "192.0.2.8" },
    });
    expect(other.status).toBe(200);
    expect((await waiting).status).toBe(200);
  });

  it("keeps its own read again in line when a browser that joined it gives up", async () => {
    let failing = true;
    let blocking = false;
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reader = new GoldenReader({});
    const ownSources = reader.sources.bind(reader);
    Object.defineProperty(reader, "sources", {
      value: (...args: Parameters<typeof ownSources>) =>
        failing ? Promise.reject(new Error("statement timeout")) : ownSources(...args),
    });
    const ownRollup = reader.rollup.bind(reader);
    reader.rollup = async (...args) => {
      if (blocking) await released;
      return ownRollup(...args);
    };
    const reads = readGate(6, { waitMs: 5_000 });
    const app = createApp({
      logger: { error: () => undefined },
      now: () => NOW,
      clientClasses: classes(),
      peerAddress: (context) => context.req.header("x-test-peer") ?? "192.0.2.1",
      stats: new StatsService(reader, () => NOW, { sourcesGraceMs: 10, sourcesDeadlineMs: 5_000 }),
      statsReads: reads,
    });
    const held = await app.request(PATH, browser);
    expect(await held.json()).not.toHaveProperty("sources");
    failing = false;
    blocking = true;
    const blocker = app.request("/api/v1/stats/period?from=2026-09-01&to=2026-09-02", {
      headers: { "x-test-peer": "192.0.2.9" },
    });
    await until(() => reads.inFlight() === 6);
    blocking = false;
    const asked = app.request(PATH, assistant);
    await until(() => reads.waiting() === 1);
    const leaving = new AbortController();
    const joined = app.request(PATH, {
      headers: { "x-test-peer": "192.0.2.8" },
      signal: leaving.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    leaving.abort();
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    const answered = await asked;
    expect(answered.status).toBe(200);
    expect(((await answered.json()) as { sources: unknown[] }).sources).toHaveLength(2);
    expect((await blocker).status).toBe(200);
    await Promise.resolve(joined).catch(() => undefined);
  });

  it("is answered without a block by a service that names no sources, as the route has none", async () => {
    const reader = new GoldenReader({});
    Object.defineProperty(reader, "sources", { value: undefined });
    const asked = await appWith(reader, {}).request(PATH, assistant);
    expect(asked.status).toBe(200);
    expect(await asked.json()).not.toHaveProperty("sources");
  });
});

describe("the assistant's reliability and its sources block", () => {
  const path = `${JOURNEY_RELIABILITY_PATH}?train=hsr~596&train=reg~4711`;

  it("waits the whole deadline for the block, where a browser waits its grace after the figures", async () => {
    const app = appWith(slowReader(150), { sourcesGraceMs: 10, sourcesDeadlineMs: 5_000 });
    const seen = await app.request(path, browser);
    expect(seen.status).toBe(200);
    expect(seen.headers.get("cache-control")).toBe("public, max-age=15");
    expect(await seen.json()).not.toHaveProperty("sources");
    const asked = await app.request(path, assistant);
    expect(asked.status).toBe(200);
    expect(asked.headers.get("cache-control")).toBe("public, max-age=300");
    expect(((await asked.json()) as { sources: unknown[] }).sources).toHaveLength(2);
  });

  it("is refused, to try again, when even the whole deadline brings no block", async () => {
    const app = appWith(slowReader(null), { sourcesGraceMs: 10, sourcesDeadlineMs: 50 });
    const asked = await app.request(path, assistant);
    expect(asked.status).toBe(503);
    expect(await asked.json()).toEqual({ error: "stats_unavailable" });
    expect((await app.request(path, browser)).status).toBe(200);
  });
});
