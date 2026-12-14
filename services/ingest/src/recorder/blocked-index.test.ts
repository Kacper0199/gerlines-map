import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FetchRecord } from "../storage/sidecar.ts";
import { FakeIndex } from "../testing/fake-index.ts";
import {
  advanceSlots,
  captureLog,
  fetchedAtLeast,
  type LocalFeed,
  localConfig,
  localSource,
  recordedObjects,
  startLocalFeed,
} from "../testing/local-feed.ts";
import { until } from "../testing/until.ts";
import { VirtualClock } from "../testing/virtual-clock.ts";
import { runRecorder } from "./recorder.ts";

const START = Date.parse("2026-11-14T22:00:00.000Z");
const IDS = ["lk-a", "lk-b", "lk-c"];

/** An index whose object writes wait, as behind a table lock, until `release` is called. */
class LockedIndex extends FakeIndex {
  private opened: () => void = () => undefined;
  private readonly lock = new Promise<void>((resolve) => {
    this.opened = resolve;
  });

  release(): void {
    this.opened();
  }

  override async insertObjects(records: readonly FetchRecord[]): Promise<number> {
    await this.lock;
    return super.insertObjects(records);
  }
}

let feed: LocalFeed;
let root: string;

beforeAll(async () => {
  feed = await startLocalFeed();
});

afterAll(async () => {
  await feed.close();
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gerlines-blocked-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("the recorder while its index writes are blocked", { timeout: 30_000 }, () => {
  it("keeps fetching on every slot, and the blocked writes land once the lock is gone", async () => {
    const clock = new VirtualClock(START);
    const index = new LockedIndex();
    const { logger, lines } = captureLog();
    const controller = new AbortController();
    const running = runRecorder({
      config: { ...localConfig(root), maxInFlight: 2 },
      clock,
      logger,
      index,
      signal: controller.signal,
      random: () => 0,
      sources: IDS.map((id) => localSource(feed.base, id, 5_000)),
      providerLimits: Object.fromEntries(
        IDS.map((id) => [id, { capacity: 100, refillEveryMs: 1 }]),
      ),
      freeBytes: async () => 10,
    });
    const fetched = () => lines.filter((line) => line.message === "fetched").length;
    try {
      await until(() => lines.some((line) => line.message === "recorder started"), "the start");
      await advanceSlots(clock, {
        from: START,
        periodMs: 5_000,
        slots: 12,
        ready: (slot) => fetchedAtLeast(lines, IDS, slot + 1),
      });
      const whileLocked = fetched();
      const indexedWhileLocked = index.objects.size;
      index.release();
      await until(
        async () => (await recordedObjects(root, IDS)).every((id) => index.objects.has(id)),
        "the released writes",
      );

      expect(whileLocked).toBe(IDS.length * 13);
      expect(indexedWhileLocked).toBe(0);
    } finally {
      index.release();
      controller.abort();
      await running;
    }
    expect([...index.objects.keys()].sort()).toEqual(await recordedObjects(root, IDS));
  });

  it("reconciles through a writer of its own while the live writes are blocked", async () => {
    const clock = new VirtualClock(START);
    const index = new LockedIndex();
    const reconcileIndex = new FakeIndex();
    const { logger, lines } = captureLog();
    const controller = new AbortController();
    const running = runRecorder({
      config: localConfig(root),
      clock,
      logger,
      index,
      reconcileIndex,
      signal: controller.signal,
      random: () => 0,
      sources: IDS.map((id) => localSource(feed.base, id, 5_000)),
      providerLimits: Object.fromEntries(
        IDS.map((id) => [id, { capacity: 100, refillEveryMs: 1 }]),
      ),
      freeBytes: async () => 10,
    });
    try {
      await until(() => lines.some((line) => line.message === "recorder started"), "the start");
      await advanceSlots(clock, {
        from: START,
        periodMs: 5_000,
        slots: 1,
        ready: (slot) => fetchedAtLeast(lines, IDS, slot + 1),
      });
      await until(() => reconcileIndex.sources.size === IDS.length, "the reconcile's writes");

      expect([...reconcileIndex.sources].sort()).toEqual([...IDS].sort());
      expect(index.objects.size).toBe(0);
    } finally {
      index.release();
      controller.abort();
      await running;
    }
  });
});
