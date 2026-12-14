import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hazardSources } from "./hazards/sources.ts";
import { recorderSources, type SourceDefinition } from "./sources.ts";
import { formatStatus, recorderStatus, sourceStatus, staleThresholdMs } from "./status.ts";
import { appendJsonLine } from "./storage/files.ts";
import { writeMode } from "./storage/mode.ts";
import type { FetchRecord } from "./storage/sidecar.ts";

const MINUTE = 60_000;
const sources = recorderSources({ otdChApiKey: null, sncbApiKey: null });
const byId = (id: string): SourceDefinition => {
  const source = sources.find((candidate) => candidate.id === id);
  if (!source) throw new Error(`no source ${id}`);
  return source;
};

describe("staleThresholdMs", () => {
  it("gives each feed the threshold its recorded header advances call for", () => {
    expect(staleThresholdMs(byId("delfi-gtfs-rt"))).toBe(10 * MINUTE);
    expect(staleThresholdMs(byId("delfi-gtfs-sa"))).toBe(60 * MINUTE);
    expect(staleThresholdMs(byId("ovapi-train-updates"))).toBe(20 * MINUTE);
    expect(staleThresholdMs(byId("pl-pkpic-gtfs-rt"))).toBe(10 * MINUTE);
  });

  it("falls back to three cadences, at least five minutes", () => {
    expect(staleThresholdMs(byId("gtfsde-rt"))).toBe(5 * MINUTE);
    expect(staleThresholdMs(byId("delfi-gtfs-rt-deincr"))).toBe(3 * 60 * MINUTE);
  });
});

describe("sourceStatus staleness", () => {
  let root = "";
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  async function recordAlerts(headerAgesMinutes: readonly number[], now: number): Promise<void> {
    root = await mkdtemp(join(tmpdir(), "status-"));
    const header = Math.floor((now - 40 * MINUTE) / 1000);
    const repaired = new Set<string>();
    for (const [index, ago] of headerAgesMinutes.entries()) {
      const at = new Date(now - ago * MINUTE).toISOString();
      const record: FetchRecord = {
        v: 1,
        type: "fetch",
        source: "delfi-gtfs-sa",
        run: "run",
        writer: "live",
        url: "https://example.test/sa",
        method: "GET",
        startedAt: at,
        observedAt: at,
        durationMs: 10,
        outcome: index === 0 ? "stored" : "unchanged",
        status: 200,
        headers: {},
        sha256: "a".repeat(64),
        bytes: 10,
        feed: {
          ok: true,
          gtfsRealtimeVersion: "2.0",
          incrementality: "FULL_DATASET",
          headerTimestamp: header,
          entities: 1,
          tripUpdates: 0,
          vehicles: 0,
          alerts: 1,
          deleted: 0,
        },
      };
      await appendJsonLine(
        join(root, "delfi-gtfs-sa", at.slice(0, 10), `${at.slice(11, 13)}.jsonl`),
        record,
        repaired,
      );
    }
  }

  it("does not call the alerts feed stale after 35 unchanged minutes, as recorded on a Sunday", async () => {
    const now = Date.parse("2026-10-29T12:00:30Z");
    await recordAlerts([35, 30, 25, 20, 15, 10, 5, 0], now);
    const status = await sourceStatus(root, byId("delfi-gtfs-sa"), now, 1);
    expect(status.condition).toBe("ok");
    expect(status.staleAfterSeconds).toBe(3600);
  });

  it("calls it stale once the header has not advanced for over an hour", async () => {
    const now = Date.parse("2026-10-29T12:00:30Z");
    await recordAlerts([65, 60, 50, 40, 30, 20, 10, 0], now);
    const status = await sourceStatus(root, byId("delfi-gtfs-sa"), now, 1);
    expect(status.condition).toBe("stale");
    expect(status.stale).toMatch(/has not advanced for 3900 s/);
  });
});

describe("status of the hazard feeds", () => {
  let root = "";
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = "";
  });

  const NOW = Date.parse("2026-11-12T19:00:30Z");
  const hazards = hazardSources();
  const hazard = (id: string): SourceDefinition => {
    const source = hazards.find((candidate) => candidate.id === id);
    if (!source) throw new Error(`no source ${id}`);
    return source;
  };

  async function documents(
    source: string,
    fetches: readonly { minutesAgo: number; outcome: FetchRecord["outcome"]; sha: number }[],
  ): Promise<void> {
    root ||= await mkdtemp(join(tmpdir(), "status-hazards-"));
    const repaired = new Set<string>();
    for (const fetch of fetches) {
      const at = new Date(NOW - fetch.minutesAgo * MINUTE).toISOString();
      const stored = fetch.outcome === "stored";
      const record: FetchRecord = {
        v: 1,
        type: "fetch",
        source,
        run: "run",
        writer: "live",
        url: `https://example.test/${source}`,
        method: "GET",
        startedAt: at,
        observedAt: at,
        durationMs: 10,
        outcome: fetch.outcome,
        status: fetch.outcome === "not-modified" ? 304 : 200,
        headers: {},
        ...(fetch.outcome === "not-modified"
          ? {}
          : { sha256: fetch.sha.toString(16).padStart(64, "0"), bytes: 200_000 }),
        ...(stored
          ? {
              object: {
                id: `id-${fetch.minutesAgo}`,
                key: `${source}/2026-11-12/day/${fetch.minutesAgo}`,
                encoding: "zstd-patch-v1",
                file: `${source}/2026-11-12/day.seg.zst`,
                contentType: "application/zip",
                length: 900,
              },
            }
          : {}),
      };
      await appendJsonLine(join(root, source, at.slice(0, 10), "day.jsonl"), record, repaired);
    }
  }

  const everyFiveMinutes = (from: number, outcome: FetchRecord["outcome"], sha = 1) =>
    Array.from({ length: from / 5 + 1 }, (_, i) => ({ minutesAgo: from - i * 5, outcome, sha }));

  it("calls the DWD warnings stale once the LATEST snapshot has not changed for over an hour", async () => {
    await documents("dwd-cap-warnings-de", [
      { minutesAgo: 75, outcome: "stored", sha: 1 },
      ...everyFiveMinutes(70, "not-modified"),
    ]);
    const status = await sourceStatus(root, hazard("dwd-cap-warnings-de"), NOW, 1);
    expect(status.condition).toBe("stale");
    expect(status.stale).toMatch(/payload has not changed for 4500 s/);
    expect(status.payloadUnchangedSeconds).toBe(4500);
    expect(status.staleAfterSeconds).toBe(3600);
  });

  it("keeps them ok while new snapshots keep arriving every ten minutes", async () => {
    await documents(
      "dwd-cap-warnings-de",
      everyFiveMinutes(70, "stored").map((fetch) =>
        fetch.minutesAgo % 10 === 5
          ? { ...fetch, sha: fetch.minutesAgo }
          : { ...fetch, outcome: "unchanged" as const, sha: fetch.minutesAgo + 5 },
      ),
    );
    const status = await sourceStatus(root, hazard("dwd-cap-warnings-de"), NOW, 1);
    expect(status).toMatchObject({ condition: "ok", stale: null, payloadUnchangedSeconds: 300 });
  });

  it("never calls a warning list stale for staying the same, which NINA's may for weeks", async () => {
    await documents("nina-police-map", [
      { minutesAgo: 600, outcome: "stored", sha: 1 },
      ...everyFiveMinutes(595, "not-modified"),
    ]);
    const status = await sourceStatus(root, hazard("nina-police-map"), NOW, 1);
    expect(status).toMatchObject({ condition: "ok", stale: null, payloadUnchangedSeconds: null });
  });

  it("lists every hazard feed with its cadence in the status output", async () => {
    root = await mkdtemp(join(tmpdir(), "status-hazards-"));
    const text = formatStatus(await recorderStatus(root, hazards, NOW));
    for (const source of hazards) {
      expect(text).toContain(`${source.id} (every ${source.periodMs / 1000} s`);
    }
  });

  it("keeps the unrecoverable warning lists in travel mode and holds the rest", async () => {
    await documents("dwd-cap-warnings-de", everyFiveMinutes(60, "stored"));
    await writeMode(root, "travel", new Date(NOW - 2 * 60 * MINUTE), "trip");
    const status = await recorderStatus(root, hazards, NOW);
    const condition = Object.fromEntries(
      status.sources.map((source) => [source.source, [source.condition, source.cadenceSeconds]]),
    );
    expect(condition).toMatchObject({
      "dwd-cap-warnings-de": ["ok", 900],
      "nina-mowas-map": [expect.any(String), 900],
      "nina-police-map": [expect.any(String), 900],
      "lhp-flood-alerts": [expect.any(String), 900],
      "dwd-heat-index": [expect.any(String), 21_600],
      "dwd-cap-warnings-en": ["held", 300],
      "lhp-flood-gauges": ["held", 600],
      "pegelonline-water-levels": ["held", 3600],
    });
  });
});

describe("status in travel and paused mode", () => {
  let root = "";
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  const NOW = Date.parse("2026-11-03T12:04:00Z");

  async function fetches(source: string, times: readonly number[]): Promise<void> {
    const repaired = new Set<string>();
    for (const [index, t] of times.entries()) {
      const at = new Date(t).toISOString();
      const record: FetchRecord = {
        v: 1,
        type: "fetch",
        source,
        run: "run",
        writer: "live",
        url: "https://example.test/feed",
        method: "GET",
        startedAt: at,
        observedAt: at,
        durationMs: 10,
        outcome: "stored",
        status: 200,
        headers: {},
        sha256: index.toString(16).padStart(64, "0"),
        bytes: 10,
        feed: {
          ok: true,
          gtfsRealtimeVersion: "2.0",
          incrementality: "FULL_DATASET",
          headerTimestamp: Math.floor((t - 30_000) / 1000),
          entities: 1,
          tripUpdates: 1,
          vehicles: 0,
          alerts: 0,
          deleted: 0,
        },
      };
      await appendJsonLine(
        join(root, source, at.slice(0, 10), `${at.slice(11, 13)}.jsonl`),
        record,
        repaired,
      );
    }
  }

  const everyFive = Array.from(
    { length: 12 },
    (_, i) => NOW - 4 * MINUTE - i * 5 * MINUTE,
  ).reverse();
  const everyMinuteUntilAnHourAgo = Array.from(
    { length: 30 },
    (_, i) => NOW - 60 * MINUTE - i * MINUTE,
  ).reverse();

  it("judges the travel source by its travel cadence and holds the others", async () => {
    root = await mkdtemp(join(tmpdir(), "status-travel-"));
    await writeMode(root, "travel", new Date(NOW - 2 * 60 * MINUTE), "trip");
    await fetches("delfi-mobilithek-rt", everyFive);
    await fetches("gtfsde-rt", everyMinuteUntilAnHourAgo);
    const status = await recorderStatus(
      root,
      [byId("delfi-mobilithek-rt"), byId("gtfsde-rt")],
      NOW,
    );
    const [mobilithek, gtfsde] = status.sources;
    expect(mobilithek).toMatchObject({ condition: "ok", stale: null, openGap: null, gaps: [] });
    expect(mobilithek?.cadenceSeconds).toBe(300);
    expect(gtfsde).toMatchObject({ condition: "held", stale: null, openGap: null });
    expect(formatStatus(status)).toMatch(/gtfsde-rt .*: held \(travel\)/);
  });

  it("still calls the travel source stale when its travel fetches stop", async () => {
    root = await mkdtemp(join(tmpdir(), "status-travel-"));
    await writeMode(root, "travel", new Date(NOW - 2 * 60 * MINUTE), "trip");
    await fetches(
      "delfi-mobilithek-rt",
      everyFive.map((t) => t - 30 * MINUTE),
    );
    const status = await recorderStatus(root, [byId("delfi-mobilithek-rt")], NOW);
    expect(status.sources[0]?.condition).toBe("stale");
  });

  it("holds every source while paused", async () => {
    root = await mkdtemp(join(tmpdir(), "status-paused-"));
    await writeMode(root, "paused", new Date(NOW - 2 * 60 * MINUTE), "no network");
    await fetches("delfi-mobilithek-rt", everyMinuteUntilAnHourAgo);
    const status = await recorderStatus(root, [byId("delfi-mobilithek-rt")], NOW);
    expect(status.sources[0]).toMatchObject({ condition: "held", stale: null, openGap: null });
    expect(formatStatus(status)).toMatch(/held \(paused\)/);
  });
});
