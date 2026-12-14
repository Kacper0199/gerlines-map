import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Env, loadRecorderConfig } from "../env.ts";
import type { FetchRequest } from "../fetch/http-fetch.ts";
import { silentLogger } from "../log.ts";
import { IndexSink } from "../recorder/index-sink.ts";
import { configuredSources, sourcesOff } from "../recorder/recorder.ts";
import { SourceRunner } from "../recorder/source-runner.ts";
import { PROVIDER_LIMITS } from "../sources.ts";
import { WORKS_SOURCE_IDS, worksSources } from "./sources.ts";

const config = (extra: Env = {}) => loadRecorderConfig({ RECORDINGS_DIR: "/recordings", ...extra });
const ids = (extra?: Env) =>
  configuredSources(config(extra))
    .map(({ id }) => id)
    .filter((id) => (WORKS_SOURCE_IDS as readonly string[]).includes(id));

describe("RECORDER_WORKS", () => {
  it("is off by default and for anything but 1", () => {
    expect(ids()).toEqual([]);
    expect(ids({ RECORDER_WORKS: "0" })).toEqual([]);
    expect(ids({ RECORDER_WORKS: "yes" })).toEqual([]);
    expect(ids({ RECORDER_WORKS: "1" })).toEqual([...WORKS_SOURCE_IDS]);
  });

  it("is known to RECORDER_SOURCES_OFF while off", () => {
    const off = sourcesOff(config({ RECORDER_SOURCES_OFF: "strecken-info-works" }));
    expect(off.known).toEqual(["strecken-info-works"]);
  });
});

describe("the rates of the works sources", () => {
  it("never go over the rate of a source, and name the provider", () => {
    const limits = {
      "strecken-info-disruptions": [600_000, "strecken.info (DB InfraGO)"],
      "strecken-info-works": [86_400_000, "strecken.info (DB InfraGO)"],
      "vrr-efa-notices": [60_000, "Verkehrsverbund Rhein-Ruhr (VRR)"],
    } as const;
    for (const source of worksSources()) {
      const [gapMs, attribution] = limits[source.id as keyof typeof limits];
      expect(source.permit?.gapMs, source.id).toBeGreaterThan(gapMs);
      expect(source.periodMs, source.id).toBeGreaterThanOrEqual(gapMs);
      expect(source.metadata.attribution).toBe(attribution);
      expect(PROVIDER_LIMITS[source.provider]).toBeDefined();
    }
  });

  it("holds a failed request's gap over a new runner on the same recordings", async () => {
    const root = await mkdtemp(join(tmpdir(), "gerlines-works-"));
    const sent: FetchRequest[] = [];
    let now = Date.parse("2026-01-01T00:04:00Z");
    const [first] = worksSources();
    if (!first) throw new Error("no source");
    const source = {
      ...first,
      exchange: async (request: FetchRequest) => {
        sent.push(request);
        return {
          kind: "failure" as const,
          reason: "network" as const,
          message: "refused",
          startedAt: now,
          durationMs: 1,
        };
      },
    };
    const runner = async () => {
      const made = new SourceRunner(
        source,
        {
          root,
          userAgent: "Example/0.1.0 (+https://example.org)",
          clock: { now: () => now, sleep: async () => undefined },
          random: () => 0,
          logger: silentLogger,
          index: new IndexSink(null, silentLogger),
          gate: { run: async () => ({ ran: true }), pause: () => undefined },
          isPaused: () => false,
          seedDir: null,
          signal: new AbortController().signal,
        },
        "0190a000-0000-7000-8000-000000000001",
      );
      await made.init();
      return made;
    };
    await (await runner()).attempt();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.headers["user-agent"]).toContain("Example");
    now += 300_000;
    const restarted = await runner();
    await restarted.attempt();
    expect(sent).toHaveLength(1);
    expect(restarted.nextDue(now)).toBeGreaterThanOrEqual(now + 305_000);
    now += 305_000;
    await restarted.attempt();
    expect(sent).toHaveLength(2);
  });
});
