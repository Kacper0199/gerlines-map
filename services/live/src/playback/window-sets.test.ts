import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import {
  decodeShapePack,
  encodeDelta,
  encodeKeyframe,
  shapePolyline,
  type TripRecord,
} from "@gerlines/live-frame";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HeadEntry } from "../evidence/continuity.ts";
import { FileStore } from "../publish/storage.ts";
import { createPlaybackApp } from "./app.ts";
import { PlaybackCache, type RenderedWindow } from "./cache.ts";
import { PlaybackRenderer } from "./renderer.ts";
import {
  buildMissingSets,
  buildWindowSet,
  WindowSetRunner,
  windowShapeNumbers,
} from "./window-sets.ts";

const FIXTURE = new URL("../../../../apps/web/e2e/fixture/data/live/s/3/", import.meta.url);
const EPOCH = 3;
const START = 1_761_393_600;
const NOW = START + 3600 + 86400;

let root = "";
let packs = "";
let cache: PlaybackCache;
let numbers: number[] = [];

function trip(key: number, shapeId: number | string): TripRecord {
  return {
    key,
    shapeId,
    category: "reg",
    realtime: false,
    cancelled: false,
    foreign: false,
    delay: null,
    line: "RE 1",
    trainNumber: key,
    firstStop: 0,
    stops: [
      { arrival: START, departure: START, cancelled: false, realtime: false, s: null },
      { arrival: START + 600, departure: START + 600, cancelled: false, realtime: false, s: null },
    ],
  };
}

/** Writes a window into `dir`: its keyframe names `first`, its delta adds `later`, in shape epoch `epoch`. */
async function writeWindow(
  dir: string,
  start: number,
  first: readonly (number | string)[],
  later: readonly (number | string)[],
  epoch = EPOCH,
): Promise<RenderedWindow> {
  const store = new FileStore(dir);
  const frame = { timetableVersion: 7, shapeEpoch: epoch, timeBase: start };
  await store.object(
    "k",
    100,
    encodeKeyframe({
      kind: "keyframe",
      sequence: 100,
      ...frame,
      trips: first.map((shape, i) => trip(i + 1, shape)),
    }),
  );
  await store.object(
    "d",
    101,
    encodeDelta({
      kind: "delta",
      sequence: 101,
      baseSequence: 100,
      ...frame,
      trips: later.map((shape, i) => trip(i + 50, shape)),
      removed: [],
    }),
  );
  const heads: HeadEntry[] = [
    [start, 100, 100, 101, 7],
    [start + 10, 101, 100, 101, 7],
  ];
  return {
    start,
    end: start + 3600,
    heads,
    shapeEpoch: epoch,
    firstSequence: 100,
    lastSequence: 101,
    wallSeconds: 0.1,
    deltaInterval: 10,
    keyframeInterval: 300,
  };
}

async function rendered(
  start: number,
  first: readonly (number | string)[],
  later: readonly (number | string)[],
  epoch = EPOCH,
): Promise<{ dir: string; window: RenderedWindow }> {
  const dir = await cache.scratchDirectory(start);
  return { dir, window: await writeWindow(dir, start, first, later, epoch) };
}

async function put(start: number, first: readonly (number | string)[], later: readonly number[]) {
  const { dir, window } = await rendered(start, first, later);
  return cache.put(window, dir);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "playback-sets-"));
  packs = await mkdtemp(join(tmpdir(), "playback-packs-"));
  cache = new PlaybackCache(root);
  const store = new FileStore(packs);
  const names = (await readdir(FIXTURE)).filter((name) => name.endsWith(".bin")).slice(0, 5);
  numbers = names.map((name) => Number.parseInt(name, 10)).sort((a, b) => a - b);
  for (const number of numbers) {
    await store.pack(
      EPOCH,
      number,
      new Uint8Array(await readFile(new URL(`${number}.bin`, FIXTURE))),
    );
  }
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(packs, { recursive: true, force: true });
});

const app = () => createPlaybackApp({ cache, renderer: null, now: () => NOW });

describe("the pack set of a playback window", () => {
  it("names every shape the keyframes and deltas of the window name", async () => {
    const [a, b, c] = numbers as [number, number, number];
    const index = await put(START, [b, a, b], [c, 999_999_999]);
    expect(await windowShapeNumbers(cache, index)).toEqual([a, b, c, 999_999_999]);
  });

  it("is built under the window's revision, named in its index and served in the encoding asked for", async () => {
    const [a, b, c] = numbers as [number, number, number];
    const index = await put(START, [a, b], [c, 999_999_999]);
    const report = await buildWindowSet(cache, START, { packs, partVertices: 1 });
    expect(report).toMatchObject({
      start: START,
      revision: index.revision,
      status: "built",
      parts: 3,
      shapes: 3,
      absent: 1,
      corrupt: [],
    });
    expect(report?.vertices).toBeLessThan((report?.fullVertices ?? 0) / 2);
    const now = await cache.index(START);
    expect(now?.revision).toBe(index.revision);
    expect(now?.shapeSet).toMatchObject({ parts: 3, shapes: 3, absent: 1 });
    expect(now?.storedBytes).toBe(index.storedBytes + (now?.shapeSet?.bytes ?? 0));
    expect((await cache.revisionIndex(START, index.revision))?.shapeSet).toEqual(now?.shapeSet);
    const listed = await app().request(`/playback/v1/w/${START}`);
    expect(((await listed.json()) as { data: { shapeSet: unknown } }).data.shapeSet).toEqual(
      now?.shapeSet,
    );

    const seen: number[] = [];
    for (let part = 0; part < 3; part++) {
      const path = `/playback/v1/w/${START}/${index.revision}/s/${part}.bin`;
      const br = await app().request(path, { headers: { "Accept-Encoding": "br" } });
      expect(br.status).toBe(200);
      expect(br.headers.get("content-encoding")).toBe("br");
      expect(br.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      const plain = brotliDecompressSync(new Uint8Array(await br.arrayBuffer()));
      const gz = await app().request(path, { headers: { "Accept-Encoding": "gzip" } });
      expect(Buffer.compare(gunzipSync(new Uint8Array(await gz.arrayBuffer())), plain)).toBe(0);
      const bare = await app().request(path);
      expect(Buffer.compare(Buffer.from(await bare.arrayBuffer()), plain)).toBe(0);
      const view = decodeShapePack(plain);
      expect(view.header.shapeEpoch).toBe(EPOCH);
      expect(view.header.timetableVersion).toBe(7);
      expect(view.compact).toBe(true);
      expect(Array.from(view.absent ?? [])).toEqual(part === 0 ? [999_999_999] : []);
      expect(shapePolyline(view, 0).simplified).toEqual({ distance: 5, height: 2 });
      seen.push(view.number?.[0] as number);
    }
    expect(seen.sort((x, y) => x - y)).toEqual([a, b, c]);
    for (const path of [`s/3.bin`, `s/00.bin`, `s/x.bin`, `s/0`, `s/shapes.json`]) {
      const response = await app().request(`/playback/v1/w/${START}/${index.revision}/${path}`);
      expect(response.status).toBe(404);
    }
  });

  it("holds full shapes when simplifying is off", async () => {
    const [a] = numbers as [number];
    const index = await put(START, [a], []);
    const report = await buildWindowSet(cache, START, { packs, simplify: null });
    expect(report?.vertices).toBe(report?.fullVertices);
    const response = await app().request(`/playback/v1/w/${START}/${index.revision}/s/0.bin`);
    const view = decodeShapePack(new Uint8Array(await response.arrayBuffer()));
    const single = decodeShapePack(new Uint8Array(await readFile(new URL(`${a}.bin`, FIXTURE))));
    expect(shapePolyline(view, 0)).toEqual(shapePolyline(single, 0));
  });

  it("keeps a set that is there, and serves none for a window without one", async () => {
    const [a, b] = numbers as [number, number];
    const index = await put(START, [a], []);
    const missing = await app().request(`/playback/v1/w/${START}/${index.revision}/s/0.bin`);
    expect(missing.status).toBe(404);
    await buildWindowSet(cache, START, { packs });
    const first = await cache.index(START);
    const again = await buildWindowSet(cache, START, { packs, partVertices: 1 });
    expect(again).toMatchObject({ status: "kept", parts: 1, shapes: 1 });
    expect(await cache.index(START)).toEqual(first);
    expect(await buildWindowSet(cache, START + 3600, { packs })).toBeNull();
    expect(b).toBeGreaterThan(0);
  });

  it("builds no set for frames that name shapes by hash", async () => {
    const { dir, window } = await rendered(START, ["00112233445566aa"], [], 0);
    await cache.put(window, dir);
    expect(await buildWindowSet(cache, START, { packs })).toMatchObject({
      status: "skipped",
      reason: "shapes named by hash",
    });
    expect((await cache.index(START))?.shapeSet).toBeUndefined();
  });

  it("does not name a set in a window that was rendered again meanwhile", async () => {
    const [a, b] = numbers as [number, number];
    const old = await put(START, [a], []);
    const next = await put(START, [a, b], []);
    expect(next.revision).not.toBe(old.revision);
    const files = new Map([["0.bin.br", Uint8Array.of(1, 2, 3)]]);
    const set = { parts: 1, shapes: 1, absent: 0 };
    expect(await cache.attachShapeSet(START, old.revision, files, set)).toBeNull();
    expect((await cache.index(START))?.shapeSet).toBeUndefined();
    expect(await cache.attachShapeSet(START + 7200, old.revision, files, set)).toBeNull();
  });

  it("builds the sets of every window that lacks one and counts them in the window's bytes", async () => {
    const [a, b, c, d] = numbers as [number, number, number, number];
    await put(START, [a, b], [c]);
    await put(START + 3600, [b, c], [d]);
    await buildWindowSet(cache, START, { packs });
    const reports = await buildMissingSets(cache, { packs });
    expect(reports.map((report) => [report.start, report.status, report.shapes])).toEqual([
      [START, "kept", 3],
      [START + 3600, "built", 3],
    ]);
    const removed = await cache.prune({ budgetBytes: 1, now: NOW });
    expect(removed).toEqual([START, START + 3600]);
  });

  it("reports a window whose set cannot be built and still builds the others", async () => {
    const [a, b, c] = numbers as [number, number, number];
    await put(START, [a], [b]);
    await put(START + 3600, [b], [c]);
    const attach = vi.spyOn(cache, "attachShapeSet");
    attach.mockRejectedValueOnce(new Error("ENOSPC: no space left on device"));
    const reports = await buildMissingSets(cache, { packs });
    expect(reports.map((report) => [report.start, report.status])).toEqual([
      [START, "failed"],
      [START + 3600, "built"],
    ]);
    expect(reports[0]?.reason).toContain("ENOSPC");
    expect((await cache.index(START))?.shapeSet).toBeUndefined();
    expect((await cache.index(START + 3600))?.shapeSet?.shapes).toBe(2);
  });

  it("builds a set on a worker thread, one window after the other, and says when one fails", async () => {
    const [a, b, c] = numbers as [number, number, number];
    const first = await put(START, [a], [b]);
    await put(START + 3600, [b], [c]);
    const runner = new WindowSetRunner(root, packs);
    try {
      const [one, two, none] = await Promise.all([
        runner.run(START),
        runner.run(START + 3600),
        runner.run(START + 7200),
      ]);
      expect(one).toMatchObject({ status: "built", revision: first.revision, shapes: 2 });
      expect(two).toMatchObject({ status: "built", shapes: 2 });
      expect(none).toBeNull();
      expect((await cache.index(START))?.shapeSet).toMatchObject({ parts: 1, shapes: 2 });
      expect(await runner.run(START)).toMatchObject({ status: "kept" });
    } finally {
      await runner.close();
    }
    const gone = new WindowSetRunner(join(root, "index.json", "no-directory"), packs);
    try {
      expect(await gone.run(START)).toBeNull();
    } finally {
      await gone.close();
    }
  });

  it("gets its set right after a render on request, and stays without one when building fails", async () => {
    const [a, b] = numbers as [number, number];
    const failures: number[] = [];
    const renderer = (afterCommit: () => Promise<void>) =>
      new PlaybackRenderer(cache, (start, _end, out) => writeWindow(out, start, [a], [b]), {
        maxPending: 1,
        afterCommit,
        onError: (start) => failures.push(start),
      });
    const built = await renderer(async () => {
      await buildWindowSet(cache, START, { packs });
    }).request(START, START + 3600).done;
    expect(built?.shapeSet).toMatchObject({ parts: 1, shapes: 2 });
    const plain = await renderer(async () => {
      throw new Error("no packs");
    }).request(START + 3600, START + 7200).done;
    expect(plain?.start).toBe(START + 3600);
    expect(plain?.shapeSet).toBeUndefined();
    expect(failures).toEqual([START + 3600]);
  });
});
