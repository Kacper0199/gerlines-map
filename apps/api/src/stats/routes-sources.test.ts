import { describe, expect, it } from "vitest";
import { createApp } from "../app.ts";
import { WITHOUT_SOURCES_TTL_MS } from "./cache.ts";
import { StatsService } from "./service.ts";
import { GoldenReader } from "./test-data.ts";

const NOW = Date.parse("2026-11-07T14:30:00Z");
const PATH = "/api/v1/stats/period?from=2026-10-01&to=2026-10-02";

describe("the statistics routes and the sources block", () => {
  it("keep an answer that went out without its block for 15 s only, so a later one carries it", async () => {
    let now = NOW;
    let failing = true;
    const reader = new GoldenReader({});
    const own = reader.sources.bind(reader);
    Object.defineProperty(reader, "sources", {
      value: (...args: Parameters<typeof own>) =>
        failing ? Promise.reject(new Error("statement timeout")) : own(...args),
    });
    const app = createApp({
      stats: new StatsService(reader, () => now),
      logger: { error: () => undefined },
      now: () => now,
      elapsed: () => now,
    });
    const first = await app.request(PATH);
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("public, max-age=15");
    expect(await first.json()).not.toHaveProperty("sources");
    failing = false;
    const held = await app.request(PATH);
    expect(await held.json()).not.toHaveProperty("sources");
    now += WITHOUT_SOURCES_TTL_MS;
    const later = await app.request(PATH);
    expect(later.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(((await later.json()) as { sources: unknown[] }).sources.length).toBeGreaterThan(0);
  });

  it("keep an answer whose block was built from days known to have changed for 15 s only", async () => {
    let now = NOW;
    const reader = new GoldenReader({});
    reader.staleSources = true;
    const app = createApp({
      stats: new StatsService(reader, () => now),
      logger: { error: () => undefined },
      now: () => now,
      elapsed: () => now,
    });
    const first = await app.request(PATH);
    expect(first.headers.get("cache-control")).toBe("public, max-age=15");
    expect(((await first.json()) as { sources: unknown[] }).sources.length).toBeGreaterThan(0);
    reader.staleSources = false;
    now += WITHOUT_SOURCES_TTL_MS - 1;
    await app.request(PATH);
    expect(reader.sourceCalls).toHaveLength(1);
    now += 1;
    const later = await app.request(PATH);
    expect(reader.sourceCalls).toHaveLength(2);
    expect(later.headers.get("cache-control")).toBe("public, max-age=3600");
  });
});
