import { Worker } from "node:worker_threads";
import { decodeDelta, decodeKeyframe, FrameDecodeError, frameToObject } from "@gerlines/live-frame";
import { compressedCopies, diskFiles, encodeSet, ShapeCache } from "../shapes/set-build.ts";
import { PACK_SET_PART_VERTICES } from "../shapes/sets.ts";
import { packSetLimits, type SimplifyLimits } from "../shapes/simplify.ts";
import type { PlaybackCache, PlaybackIndex } from "./cache.ts";

export interface WindowSetOptions {
  /** The live directory that holds the single packs (`s/<epoch>/<number>.bin`). */
  readonly packs: string;
  /** The limits the shapes are simplified to, null for full shapes; by default those of live pack sets. */
  readonly simplify?: SimplifyLimits | null;
  readonly partVertices?: number;
  /** Decoded shapes kept between windows of one job: neighbouring hours share most of them. */
  readonly shapes?: ShapeCache;
}

export interface WindowSetReport {
  readonly start: number;
  readonly revision: string;
  readonly status: "built" | "kept" | "skipped" | "failed";
  readonly parts?: number;
  readonly shapes?: number;
  readonly absent?: number;
  readonly corrupt?: readonly number[];
  readonly vertices?: number;
  readonly fullVertices?: number;
  readonly brBytes?: number;
  readonly seconds?: number;
  /** Why a window was skipped (its frames name shapes by hash, or it changed while the set was built) or failed. */
  readonly reason?: string;
}

/** One window's set to build, as plain data so it can cross to a worker thread. */
export interface WindowSetJob {
  readonly cache: string;
  readonly start: number;
  readonly packs: string;
}

/** Every shape number the frames of a window's revision name, ascending. */
export async function windowShapeNumbers(
  cache: PlaybackCache,
  index: PlaybackIndex,
): Promise<number[]> {
  const reader = cache.reader(index.start, index.revision);
  const numbers = new Set<number>();
  for (const path of await cache.frames(index.start, index.revision)) {
    const bytes = await reader.read(path);
    if (!bytes) continue;
    try {
      const view = path.startsWith("k/") ? decodeKeyframe(bytes) : decodeDelta(bytes);
      for (const trip of frameToObject(view).trips) {
        if (typeof trip.shapeId === "number") numbers.add(trip.shapeId);
      }
    } catch (error) {
      if (!(error instanceof FrameDecodeError)) throw error;
    }
  }
  return [...numbers].sort((a, b) => a - b);
}

/**
 * Builds the pack set of a rendered window (ADR-0014): every shape its keyframes and deltas name,
 * as the parts of a live base set (FORMAT.md 4.2, simplified as 5.6 says), stored under the
 * window's revision and named in its index. A visitor who picks a past hour then reads its tracks
 * in a few requests instead of one per shape. A window that has its set keeps it.
 */
export async function buildWindowSet(
  cache: PlaybackCache,
  start: number,
  options: WindowSetOptions,
): Promise<WindowSetReport | null> {
  const index = await cache.index(start);
  if (!index) return null;
  const { revision } = index;
  if (index.shapeSet) {
    const { parts, shapes, absent } = index.shapeSet;
    return { start, revision, status: "kept", parts, shapes, absent };
  }
  if (index.shapeEpoch === 0) {
    return { start, revision, status: "skipped", reason: "shapes named by hash" };
  }
  const started = performance.now();
  const wanted = await windowShapeNumbers(cache, index);
  const set = encodeSet(
    {
      root: options.packs,
      epoch: index.shapeEpoch,
      id: start,
      timetableVersion: index.heads[0]?.[4] ?? 0,
      wanted,
      previous: null,
      partVertices: options.partVertices ?? PACK_SET_PART_VERTICES,
      simplify: options.simplify === undefined ? packSetLimits() : options.simplify,
    },
    options.shapes ?? new ShapeCache(),
    diskFiles,
  );
  const files = new Map<string, Uint8Array>();
  let brBytes = 0;
  set.parts.forEach((bytes, part) => {
    const { br, gz } = compressedCopies(bytes);
    files.set(`${part}.bin.br`, br);
    files.set(`${part}.bin.gz`, gz);
    brBytes += br.length;
  });
  const summary = { parts: set.parts.length, shapes: set.numbers.length, absent: set.absent };
  const attached = await cache.attachShapeSet(start, revision, files, summary);
  if (!attached) return { start, revision, status: "skipped", reason: "the window changed" };
  return {
    start,
    revision,
    status: "built",
    ...summary,
    corrupt: set.corrupt,
    vertices: set.vertices,
    fullVertices: set.fullVertices,
    brBytes,
    seconds: Math.round((performance.now() - started) / 100) / 10,
  };
}

/**
 * Builds the pack set of every window of the cache that has none, oldest first. A window whose
 * set cannot be built is reported as failed and stays as it is; the others are still built.
 */
export async function buildMissingSets(
  cache: PlaybackCache,
  options: WindowSetOptions,
): Promise<WindowSetReport[]> {
  const shapes = options.shapes ?? new ShapeCache();
  const reports: WindowSetReport[] = [];
  for (const { start, revision } of await cache.list()) {
    try {
      const report = await buildWindowSet(cache, start, { ...options, shapes });
      if (report) reports.push(report);
    } catch (error) {
      reports.push({ start, revision, status: "failed", reason: String(error).slice(0, 300) });
    }
  }
  return reports;
}

/**
 * Builds window sets on a worker thread of its own, one after the other: reading, simplifying,
 * encoding and compressing the shapes of an hour take seconds of CPU, which a server that also
 * answers requests must not spend on its own thread.
 */
export class WindowSetRunner {
  readonly #cache: string;
  readonly #packs: string;
  #worker: Worker | null = null;
  #settle: {
    resolve: (report: WindowSetReport | null) => void;
    reject: (error: Error) => void;
  } | null = null;
  #tail: Promise<unknown> = Promise.resolve();

  constructor(cache: string, packs: string) {
    this.#cache = cache;
    this.#packs = packs;
  }

  /** The set of the window that starts at `start`; resolves like `buildWindowSet`. */
  run(start: number): Promise<WindowSetReport | null> {
    const job: WindowSetJob = { cache: this.#cache, start, packs: this.#packs };
    const done = this.#tail.then(
      () =>
        new Promise<WindowSetReport | null>((resolve, reject) => {
          this.#settle = { resolve, reject };
          this.#start().postMessage(job);
        }),
    );
    this.#tail = done.catch(() => undefined);
    return done;
  }

  #start(): Worker {
    if (this.#worker) return this.#worker;
    const worker = new Worker(new URL("./window-set-worker.ts", import.meta.url));
    worker.on(
      "message",
      (message: { ok: boolean; report?: WindowSetReport | null; error?: string }) => {
        const settle = this.#settle;
        this.#settle = null;
        if (message.ok) settle?.resolve(message.report ?? null);
        else settle?.reject(new Error(message.error ?? "window set build failed"));
      },
    );
    worker.on("error", (error) => this.#fail(error));
    worker.on("exit", (code) => this.#fail(new Error(`window set worker exited with ${code}`)));
    worker.unref();
    this.#worker = worker;
    return worker;
  }

  #fail(error: Error): void {
    this.#worker = null;
    const settle = this.#settle;
    this.#settle = null;
    settle?.reject(error);
  }

  async close(): Promise<void> {
    const worker = this.#worker;
    this.#worker = null;
    await worker?.terminate();
  }
}
