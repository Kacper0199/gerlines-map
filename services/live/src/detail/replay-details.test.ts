import { describe, expect, it } from "vitest";
import type { DetailRef } from "./model.ts";
import { HEARTBEAT_LIMIT_MS, ReplayDetails, writeFrameKeys } from "./replay-details.ts";
import type { LoadedDetails } from "./repository.ts";
import type { ValkeyPipeline } from "./store.ts";

function ref(tripInstanceId: string): DetailRef {
  return {
    tripInstanceId,
    serviceDate: "2026-11-13",
    feedVersionId: 3,
    tripKey: "t",
    frameKey: null,
  };
}

function pipelineInto(commands: unknown[][], error: Error | null = null): ValkeyPipeline {
  const pipeline: ValkeyPipeline = {
    set: (...args) => {
      commands.push(args);
      return pipeline;
    },
    hset: () => pipeline,
    del: () => pipeline,
    expire: () => pipeline,
    exec: async () => [[error, "OK"]],
  };
  return pipeline;
}

const ID = "0b7e6c1a-3f2d-5a4b-8c9d-1e2f3a4b5c01";
const PLACES = [0, 1].map((n) => `6f1c2a1e-1a52-4c8e-9a3b-0d6a2f4c1b0${n}`);

function loadedWith(id: string): LoadedDetails {
  const at = Date.parse("2026-11-13T18:00:00Z");
  return {
    instances: [
      {
        ref: { ...ref(id), tripKey: "k" },
        trip: {
          feedVersionId: 3,
          tripKey: "k",
          categoryCode: "rfast",
          isForeign: false,
          line: "RE10",
          tripShortName: "18396",
          headsign: null,
          operatorId: null,
          product: null,
          shapeQaStatus: "pass",
        },
        staticStops: PLACES.map((stopPlaceId, index) => ({
          index,
          stopPlaceId,
          scheduledArrival: index === 0 ? null : at,
          scheduledDeparture: index === 0 ? at - 600_000 : null,
          platform: "1",
          passenger: true,
        })),
        instance: null,
        events: [],
        activity: [],
      },
    ],
    places: new Map(PLACES.map((id) => [id, { name: id, displayName: null, location: null }])),
    operators: new Map(),
    sources: new Map(),
    feedObservedAt: new Map(),
  };
}

describe("writeFrameKeys", () => {
  it("names the trip instance of every frame key with the lifetime given", async () => {
    const commands: unknown[][] = [];
    await writeFrameKeys({ pipeline: () => pipelineInto(commands) }, [[7, "a"]], 60);
    expect(commands).toEqual([["live:inst:7", "a", "EX", 60]]);
  });

  it("reports a refused write", async () => {
    const client = { pipeline: () => pipelineInto([], new Error("OOM")) };
    await expect(writeFrameKeys(client, [[7, "a"]], 60)).rejects.toThrow("OOM");
  });
});

describe("ReplayDetails", () => {
  it("loads the trains running at the instant as known then, with their frame keys, in batches", async () => {
    const refs = Array.from({ length: 501 }, (_, i) => ref(`id-${i}`));
    const loads: { refs: readonly DetailRef[]; asOf: number; mode: string }[] = [];
    const confirmed: [number, ReadonlyMap<string, number>][] = [];
    const feedObservedAt = new Map([["delfi-gtfs-rt", 900]]);
    const details = new ReplayDetails({
      running: async () => refs,
      repository: {
        load: async (batch, asOf, mode) => {
          loads.push({ refs: batch, asOf, mode });
          return {
            instances: [],
            places: new Map(),
            operators: new Map(),
            sources: new Map(),
            feedObservedAt,
          } satisfies LoadedDetails;
        },
      },
      store: {
        write: async () => undefined,
        confirm: async (at, feeds) => void confirmed.push([at, feeds]),
        discard: async () => undefined,
        unconfirm: async () => undefined,
      },
      keys: [[42, "id-0"]],
    });
    expect(await details.update(1_000)).toEqual({ running: 501, written: 0 });
    expect(loads.map((load) => load.refs.length)).toEqual([500, 1]);
    expect(loads.every((load) => load.asOf === 1_000 && load.mode === "history")).toBe(true);
    expect(loads[0]?.refs.slice(0, 2).map((r) => r.frameKey)).toEqual([42, null]);
    expect(confirmed).toEqual([[1_000, feedObservedAt]]);
  });

  it("confirms between rounds only near a finished one", async () => {
    const confirmed: number[] = [];
    const details = new ReplayDetails({
      running: async () => [],
      repository: { load: async () => Promise.reject(new Error("not read without trains")) },
      store: {
        write: async () => undefined,
        confirm: async (at) => void confirmed.push(at),
        discard: async () => undefined,
        unconfirm: async () => undefined,
      },
      keys: [],
    });
    expect(await details.heartbeat(1_000)).toBe(false);
    await details.update(1_000);
    expect(await details.heartbeat(1_000 + HEARTBEAT_LIMIT_MS)).toBe(true);
    expect(await details.heartbeat(1_001 + HEARTBEAT_LIMIT_MS)).toBe(false);
    expect(await details.heartbeat(999)).toBe(false);
    expect(confirmed).toEqual([1_000, 1_000 + HEARTBEAT_LIMIT_MS]);
  });

  it("drops the written details and the confirmation before a round of an earlier instant", async () => {
    const steps: string[] = [];
    const details = new ReplayDetails({
      running: async () => [ref(ID)],
      repository: { load: async () => loadedWith(ID) },
      store: {
        write: async (list) => void steps.push(`write ${list.map((d) => d.tripInstanceId)}`),
        confirm: async (at) => void steps.push(`confirm ${at}`),
        discard: async (ids) => void steps.push(`discard ${ids}`),
        unconfirm: async () => void steps.push("unconfirm"),
      },
      keys: [],
    });
    const later = Date.parse("2026-11-13T18:00:00Z");
    const earlier = Date.parse("2026-11-13T14:00:00Z");
    await details.update(later);
    const round = (at: number) => [`write ${ID}`, `confirm ${at}`];
    expect(steps).toEqual(round(later));
    await details.update(earlier);
    expect(steps.slice(2)).toEqual(["unconfirm", `discard ${ID}`, ...round(earlier)]);
  });

  it("takes the confirmation back at the first heartbeat after the replay started again", async () => {
    const steps: string[] = [];
    let release: () => void = () => undefined;
    const details = new ReplayDetails({
      running: () => new Promise((resolve) => (release = () => resolve([]))),
      repository: { load: async () => Promise.reject(new Error("not read without trains")) },
      store: {
        write: async () => undefined,
        confirm: async (at) => void steps.push(`confirm ${at}`),
        discard: async () => undefined,
        unconfirm: async () => void steps.push("unconfirm"),
      },
      keys: [],
    });
    const slow = details.update(5_000);
    expect(await details.heartbeat(1_000)).toBe(false);
    release();
    await slow;
    expect(steps).toEqual(["unconfirm"]);
  });
});
