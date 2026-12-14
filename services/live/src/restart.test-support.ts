import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TripRecord } from "@gerlines/live-frame";
import type Valkey from "iovalkey";
import { expect } from "vitest";
import { LiveEngine } from "./engine/engine.ts";
import { checkChain } from "./evidence/chain-check.ts";
import type { HeadEntry } from "./evidence/continuity.ts";
import type { StaticRun } from "./model.ts";
import { SEQUENCE_EPOCH } from "./publish/restore.ts";
import { FileStore } from "./publish/storage.ts";
import { listedSink, type OpenedChain, openChain } from "./run.ts";
import type { FeedVersionInfo, TimetableSource } from "./timetable/loader.ts";

/** 2026-10-25T10:00:00Z. */
export const T = 1_792_922_400;
/** Trains admitted at the first tick, so their keys run ahead of the clock as at a real start. */
export const TRAINS = 30;

const V1: FeedVersionInfo = {
  feedVersionId: 1,
  publishedOn: "2026-10-19",
  validFrom: null,
  validTo: null,
};

function run(id: number, start: number): StaticRun {
  const stops = 3;
  return {
    instanceId: `00000000-0000-5000-8000-${String(id).padStart(12, "0")}`,
    serviceDate: "2026-10-25",
    feedVersionId: 1,
    tripKey: `t${id}`,
    category: "reg",
    categoryCode: "reg",
    foreign: false,
    line: `RB ${id}`,
    trainNumber: 1000 + id,
    shortName: String(1000 + id),
    operatorId: null,
    patternId: `p${id}`,
    stopPlaces: Array.from({ length: stops }, (_, j) => `place-${id}-${j}`),
    arrivals: Float64Array.from({ length: stops }, (_, j) => start + j * 660 - (j === 0 ? 0 : 60)),
    departures: Float64Array.from({ length: stops }, (_, j) => start + j * 660),
    passThrough: new Uint8Array(stops),
    shape: {
      shapeNo: 100 + id,
      hash: "cd".repeat(32),
      length: stops * 10_000,
      stopArcs: Float64Array.from({ length: stops }, (_, j) => 500 + j * 9_000),
      qaStatus: "pass",
    },
    gap: null,
  };
}

export const restartRuns = Array.from({ length: TRAINS }, (_, i) => run(i + 1, T - 300 + 20 * i));

const timetable: TimetableSource = {
  versions: async () => [V1],
  runsOn: async (_version, day) => restartRuns.filter((r) => r.serviceDate === day),
  shapeCoverage: async (_version, day) => ({
    coverage: 1,
    runs: restartRuns.filter((r) => r.serviceDate === day).length,
  }),
  placeCoordinates: async () => new Map(),
};

/** A published output folder of its own and every head written into it. */
export class Published {
  readonly root: string;
  readonly store: FileStore;
  readonly heads: HeadEntry[] = [];

  private constructor(root: string) {
    this.root = root;
    this.store = new FileStore(root);
  }

  static async create(): Promise<Published> {
    return new Published(await mkdtemp(join(tmpdir(), "live-restart-")));
  }

  async remove(): Promise<void> {
    await rm(this.root, { recursive: true, force: true });
  }
}

/**
 * One `live run` from `from` to `to`, one tick a second, on what `openChain` gives it, through the
 * sink `live run` writes with; the folder's lock is released at the end.
 */
export async function liveRun(
  out: Published,
  valkey: Valkey | null,
  from: number,
  to: number,
): Promise<{ engine: LiveEngine; opened: OpenedChain }> {
  let now = from;
  const opened = await openChain({
    store: out.store,
    shapeEpoch: 1,
    clock: { now: () => now },
    valkey,
  });
  try {
    return await ticked(out, opened, from, to, (at) => {
      now = at;
    });
  } finally {
    await opened.lock.release();
  }
}

async function ticked(
  out: Published,
  opened: OpenedChain,
  from: number,
  to: number,
  setClock: (at: number) => void,
): Promise<{ engine: LiveEngine; opened: OpenedChain }> {
  const engine = new LiveEngine({
    timetable,
    reader: { read: async function* () {} },
    keys: opened.keys,
    sink: listedSink(opened, out.store, {
      object: (kind, sequence, bytes) => out.store.object(kind, sequence, bytes),
      head: async (bytes, head) => {
        out.heads.push([
          head.timeBase,
          head.sequence,
          head.keyframeSequence,
          head.oldestSequence,
          head.timetableVersion,
        ]);
        await out.store.head(bytes, head);
      },
    }),
    shapeEpoch: 1,
    firstSequence: opened.firstSequence,
    keyFloor: opened.keyFloor,
  });
  if (opened.restored.kind === "chain") await engine.restore(opened.restored.chain);
  for (let now = from; now <= to; now++) {
    setClock(now);
    await engine.tick(now);
  }
  return { engine, opened };
}

export function trainsByKey(state: ReadonlyMap<number, TripRecord>): Map<number, number | null> {
  return new Map([...state].map(([key, trip]) => [key, trip.trainNumber]));
}

/**
 * Two runs on one output folder with the key store lost between them (`lose`): the second
 * continues the chain, writes a head every tick, gives no restored key to another train, keys every
 * new trip above the restored ones, and clients following the heads end in the engine's state.
 */
export async function expectRestartWithLostKeys(
  valkey: Valkey | null,
  lose: () => Promise<void> | void,
): Promise<void> {
  const out = await Published.create();
  try {
    const first = await liveRun(out, valkey, T, T + 20);
    const before = trainsByKey(first.engine.currentState);
    const highestBefore = Math.max(...before.keys());
    expect(before.size).toBe(TRAINS);
    expect(highestBefore).toBeGreaterThan(T + 21 - SEQUENCE_EPOCH);
    const lastBefore = first.engine.latestSequence;

    await lose();
    const second = await liveRun(out, valkey, T + 21, T + 80);

    expect(second.opened.restored.kind).toBe("chain");
    const headsAfter = out.heads.filter(([at]) => at >= T + 21);
    expect(headsAfter).toHaveLength(60);
    for (const [, sequence] of headsAfter) expect(sequence).toBeGreaterThanOrEqual(lastBefore);
    const after = trainsByKey(second.engine.currentState);
    expect(after.size).toBe(TRAINS);
    for (const [key, train] of after) {
      if (before.has(key)) expect(train).toBe(before.get(key));
      else expect(key).toBeGreaterThan(highestBefore);
    }
    const chain = await checkChain((path) => out.store.read(path), out.heads, {
      clients: 20,
      seed: 7,
    });
    expect(chain).toMatchObject({ mismatches: 0, chainErrors: [], finalStatesEqual: true });
  } finally {
    await out.remove();
  }
}
