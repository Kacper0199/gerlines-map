import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  encodeDelta,
  encodeHead,
  encodeKeyframe,
  type Head,
  type TripRecord,
} from "@gerlines/live-frame";
import { afterEach, describe, expect, it } from "vitest";
import { keyFloorAt, newChainStart, restoreChain } from "./restore.ts";
import { FileStore } from "./storage.ts";

const N = 25_700_000;
const TIME = 1_792_922_400;
let root = "";

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

async function publishedChain(): Promise<FileStore> {
  root = await mkdtemp(join(tmpdir(), "live-restore-"));
  const store = new FileStore(root);
  const base = { timetableVersion: 1, shapeEpoch: 1, timeBase: TIME, trips: [] };
  await store.object("k", N, encodeKeyframe({ kind: "keyframe", sequence: N, ...base }));
  const delta = { kind: "delta" as const, sequence: N + 1, baseSequence: N, removed: [], ...base };
  await store.object("d", N + 1, encodeDelta(delta));
  const head: Head = {
    kind: "head",
    sequence: N + 1,
    timetableVersion: 1,
    timeBase: TIME,
    keyframeSequence: N,
    oldestSequence: N + 1,
  };
  await store.head(encodeHead(head), head);
  return store;
}

function strayDelta(sequence: number): Uint8Array {
  return encodeDelta({
    kind: "delta",
    sequence,
    baseSequence: sequence - 1,
    timetableVersion: 1,
    shapeEpoch: 1,
    timeBase: TIME + 2,
    trips: [],
    removed: [],
  });
}

describe("restoreChain", () => {
  it("continues a chain whose head names the newest object", async () => {
    const restored = await restoreChain(await publishedChain(), 1);
    expect(restored.kind).toBe("chain");
    if (restored.kind === "chain") expect(restored.chain.sequence).toBe(N + 1);
  });

  it("starts a new chain above a delta written after the head", async () => {
    const store = await publishedChain();
    await store.object("d", N + 2, strayDelta(N + 2));
    const restored = await restoreChain(store, 1);
    expect(restored).toMatchObject({ kind: "none", floor: N + 2 });
    expect(newChainStart(TIME, restored.kind === "none" ? restored.floor : 0)).toBeGreaterThan(
      N + 2,
    );
  });

  it("takes the floor from the objects when the head is missing", async () => {
    root = await mkdtemp(join(tmpdir(), "live-restore-"));
    const store = new FileStore(root);
    await store.object("d", N + 5, strayDelta(N + 5));
    expect(await restoreChain(store, 1)).toMatchObject({
      kind: "none",
      reason: "no head",
      floor: N + 5,
    });
  });

  it("starts a new chain when a delta the head names is missing", async () => {
    const store = await publishedChain();
    await rm(join(root, "d", `${N + 1}.bin`));
    expect(await restoreChain(store, 1)).toMatchObject({
      kind: "none",
      reason: `delta ${N + 1} missing`,
      floor: N + 1,
    });
  });

  it("starts a new chain when the keyframe is damaged", async () => {
    const store = await publishedChain();
    await writeFile(join(root, "k", `${N}.bin`), new Uint8Array([1, 2, 3, 4]));
    const restored = await restoreChain(store, 1);
    expect(restored.kind).toBe("none");
    if (restored.kind === "none") {
      expect(restored.reason).toMatch(/^damaged/);
      expect(restored.floor).toBe(N + 1);
    }
  });

  it("starts a new chain when the keyframe names another shape epoch", async () => {
    const store = await publishedChain();
    expect(await restoreChain(store, 2)).toMatchObject({
      kind: "none",
      reason: "keyframe of shape epoch 1, packs at 2",
      floor: N + 1,
    });
  });
});

function trip(key: number): TripRecord {
  return {
    key,
    shapeId: 7,
    category: "reg",
    realtime: false,
    cancelled: false,
    foreign: false,
    delay: null,
    line: "RB 1",
    trainNumber: 1,
    firstStop: 0,
    stops: [
      { arrival: null, departure: TIME, cancelled: false, realtime: false, s: null },
      { arrival: TIME + 600, departure: null, cancelled: false, realtime: false, s: null },
    ],
  };
}

const K = 25_696_800;

/** Keyframe N with keys K and K + 1; delta N + 1 adds K + 2; delta N + 2 removes K + 2. */
async function keyedChain(): Promise<FileStore> {
  root = await mkdtemp(join(tmpdir(), "live-restore-"));
  const store = new FileStore(root);
  const base = { timetableVersion: 1, shapeEpoch: 1, timeBase: TIME };
  const keyframe = {
    kind: "keyframe" as const,
    sequence: N,
    ...base,
    trips: [trip(K), trip(K + 1)],
  };
  await store.object("k", N, encodeKeyframe(keyframe));
  const added = { sequence: N + 1, baseSequence: N, trips: [trip(K + 2)], removed: [] };
  await store.object("d", N + 1, encodeDelta({ kind: "delta", ...base, ...added }));
  const gone = { sequence: N + 2, baseSequence: N + 1, trips: [], removed: [K + 2] };
  await store.object("d", N + 2, encodeDelta({ kind: "delta", ...base, ...gone }));
  const head: Head = {
    kind: "head",
    sequence: N + 2,
    timetableVersion: 1,
    timeBase: TIME,
    keyframeSequence: N,
    oldestSequence: N + 1,
  };
  await store.head(encodeHead(head), head);
  return store;
}

describe("restoreChain key floor", () => {
  it("is above every key of the keyframe and the deltas, also of a trip that already left", async () => {
    const restored = await restoreChain(await keyedChain(), 1);
    expect(restored.kind).toBe("chain");
    if (restored.kind === "chain") expect([...restored.chain.trips.keys()]).toEqual([K, K + 1]);
    expect(restored.keyFloor).toBe(K + 3);
  });

  it("is read from the frames on disk when the chain cannot be continued", async () => {
    const store = await keyedChain();
    await rm(join(root, "head"));
    expect(await restoreChain(store, 1)).toMatchObject({ kind: "none", keyFloor: K + 3 });
    expect(await restoreChain(await keyedChain(), 2)).toMatchObject({
      kind: "none",
      keyFloor: K + 3,
    });
  });

  it("passes over a damaged keyframe and a damaged delta", async () => {
    const store = await keyedChain();
    await writeFile(join(root, "k", `${N}.bin`), new Uint8Array([1, 2, 3, 4]));
    await writeFile(join(root, "d", `${N + 2}.bin`), new Uint8Array([5, 6, 7, 8]));
    expect(await restoreChain(store, 1)).toMatchObject({
      kind: "none",
      reason: "damaged: bad_magic",
      keyFloor: K + 3,
    });
  });

  it("is 1 without frames, so the clock floor decides", async () => {
    root = await mkdtemp(join(tmpdir(), "live-restore-"));
    const restored = await restoreChain(new FileStore(root), 1);
    expect(restored).toMatchObject({ kind: "none", keyFloor: 1 });
    expect(keyFloorAt(TIME, restored)).toBe(newChainStart(TIME, 0));
  });
});

class FailingStore extends FileStore {
  readonly fail: (relative: string) => boolean;

  constructor(dir: string, fail: (relative: string) => boolean) {
    super(dir);
    this.fail = fail;
  }

  override async load(relative: string): Promise<Buffer | null> {
    if (this.fail(relative)) {
      throw Object.assign(new Error(`EIO: i/o error, open '${relative}'`), { code: "EIO" });
    }
    return super.load(relative);
  }
}

describe("restoreChain on a store that cannot be read", () => {
  it("starts a new chain with the error code as the reason above every sequence on disk", async () => {
    const store = await keyedChain();
    const restored = await restoreChain(new FailingStore(store.root, (path) => path === "head"), 1);
    expect(restored).toMatchObject({ kind: "none", reason: "unreadable: EIO" });
    if (restored.kind === "none") expect(restored.floor).toBeGreaterThanOrEqual(N + 2);
  });

  it("names the code when a keyframe or delta read fails, keeping the key floor of what it read", async () => {
    const store = await keyedChain();
    const delta = new FailingStore(store.root, (path) => path === `d/${N + 1}.bin`);
    expect(await restoreChain(delta, 1)).toMatchObject({
      kind: "none",
      reason: "unreadable: EIO",
      floor: N + 2,
    });
    const everything = new FailingStore(store.root, () => true);
    const restored = await restoreChain(everything, 1);
    expect(restored).toMatchObject({ kind: "none", reason: "unreadable: EIO", floor: N + 2 });
    expect(keyFloorAt(TIME, restored)).toBeGreaterThanOrEqual(newChainStart(TIME, 0));
  });

  it("starts a new chain when the folder cannot be listed", async () => {
    const store = await keyedChain();
    class Unlisted extends FileStore {
      override async highestSequence(): Promise<number> {
        throw Object.assign(new Error("EACCES: permission denied, scandir"), { code: "EACCES" });
      }
    }
    expect(await restoreChain(new Unlisted(store.root), 1)).toMatchObject({
      kind: "none",
      reason: "unreadable: EACCES",
      floor: 0,
    });
  });
});

describe("restoreChain instance ids", () => {
  it("reads the ids listed beside the keyframe and the applied deltas", async () => {
    const store = await keyedChain();
    await store.writeIds("k", N, [
      [K, "a"],
      [K + 1, "b"],
    ]);
    await store.writeIds("d", N + 1, [[K + 2, "c"]]);
    const restored = await restoreChain(store, 1);
    expect(restored.kind).toBe("chain");
    if (restored.kind === "chain") {
      expect([...restored.ids]).toEqual([
        [K, "a"],
        [K + 1, "b"],
        [K + 2, "c"],
      ]);
    }
  });

  it("continues the chain without ids when none or damaged ones are listed", async () => {
    const store = await keyedChain();
    await mkdir(join(root, "ids"), { recursive: true });
    await writeFile(join(root, "ids", `k${N}.json`), "{not json");
    const restored = await restoreChain(store, 1);
    expect(restored.kind).toBe("chain");
    if (restored.kind === "chain") expect(restored.ids.size).toBe(0);
  });
});

describe("restoreChain on a read error that passes", () => {
  class Busy extends FileStore {
    failures: number;

    constructor(dir: string, failures: number) {
      super(dir);
      this.failures = failures;
    }

    override async load(relative: string): Promise<Buffer | null> {
      if (relative === "head" && this.failures > 0) {
        this.failures--;
        throw Object.assign(new Error("EMFILE: too many open files"), { code: "EMFILE" });
      }
      return super.load(relative);
    }
  }

  const noWait = { wait: async () => {} };

  it("retries EMFILE and continues the chain once the read succeeds", async () => {
    const store = await keyedChain();
    const restored = await restoreChain(new Busy(store.root, 2), 1, noWait);
    expect(restored.kind).toBe("chain");
  });

  it("fails the start instead of starting a new chain when the transient error stays", async () => {
    const store = await keyedChain();
    await expect(restoreChain(new Busy(store.root, 100), 1, noWait)).rejects.toMatchObject({
      code: "EMFILE",
    });
  });
});
