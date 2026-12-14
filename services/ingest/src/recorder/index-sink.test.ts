import { describe, expect, it } from "vitest";
import type { RunRow } from "../index-db.ts";
import { silentLogger } from "../log.ts";
import type { SourceDefinition } from "../sources.ts";
import type { FetchRecord } from "../storage/sidecar.ts";
import { FakeIndex } from "../testing/fake-index.ts";
import { captureLog } from "../testing/local-feed.ts";
import { IndexSink } from "./index-sink.ts";

const source = { id: "vbn-rt" } as SourceDefinition;
const startedAt = "2026-11-08T15:01:00.000Z";

function runRow(status: RunRow["status"] = "running"): RunRow {
  return {
    id: "run-1",
    source: source.id,
    job: "record",
    appVersion: "0.1.0",
    startedAt,
    status,
    finishedAt: status === "running" ? null : "2026-11-08T15:30:00.000Z",
    error: null,
  };
}

function fetched(n: number): FetchRecord {
  return {
    v: 2,
    type: "fetch",
    source: source.id,
    run: "run-1",
    writer: "live",
    url: "https://example.org/rt.pb",
    method: "GET",
    startedAt,
    observedAt: startedAt,
    durationMs: 10,
    outcome: "stored",
    status: 200,
    headers: {},
    sha256: `${n}`.padStart(64, "0"),
    bytes: 10,
    object: {
      id: `object-${n}`,
      key: `vbn-rt/${n}`,
      encoding: "zstd",
      file: "segment",
      contentType: "application/x-protobuf",
    },
  } as FetchRecord;
}

async function start(sink: IndexSink): Promise<void> {
  await sink.sources([source]);
  await sink.failStaleRuns(source.id, "record", "run-1", new Date(startedAt));
  await sink.run(runRow());
}

describe("IndexSink after writes the database refused", () => {
  it("writes the source and run rows again before the objects that reference them", async () => {
    const index = new FakeIndex({ failFirst: 3 });
    const sink = new IndexSink(index, silentLogger);
    await start(sink);
    expect(index.runs.size).toBe(0);

    await sink.objects([fetched(1)]);

    expect([...index.objects.keys()]).toEqual(["object-1"]);
    expect(index.runs.get("run-1")?.status).toBe("running");
    expect(index.calls.slice(3)).toEqual(["sources", "stale runs", "run", "objects"]);
  });

  it("keeps only the latest row of a run whose writes were refused", async () => {
    const index = new FakeIndex({ down: true });
    const sink = new IndexSink(index, silentLogger);
    await start(sink);
    await sink.run(runRow("succeeded"));
    index.down = false;
    index.calls.length = 0;

    await sink.objects([fetched(1)]);

    expect(index.runs.get("run-1")?.status).toBe("succeeded");
    expect(index.calls).toEqual(["sources", "stale runs", "run", "objects"]);
  });

  it("retries nothing once the rows are written", async () => {
    const index = new FakeIndex({ failFirst: 1 });
    const sink = new IndexSink(index, silentLogger);
    await start(sink);
    await sink.objects([fetched(1)]);
    index.calls.length = 0;

    await sink.objects([fetched(2)]);

    expect(index.calls).toEqual(["objects"]);
  });

  it("writes nothing extra when the database accepted every write", async () => {
    const index = new FakeIndex();
    const sink = new IndexSink(index, silentLogger);
    await start(sink);
    await sink.objects([fetched(1)]);

    expect(index.calls).toEqual(["sources", "stale runs", "run", "objects"]);
    expect(sink.dirty).toBe(false);
  });

  it("stays dirty and skips the objects while the run row is still refused", async () => {
    const index = new FakeIndex({ down: true });
    const sink = new IndexSink(index, silentLogger);
    await start(sink);

    await sink.objects([fetched(1)]);

    expect(index.objects.size).toBe(0);
    expect(sink.dirty).toBe(true);
    expect(index.calls.at(-1)).toBe("sources");
  });
});

describe("IndexSink writes only what a write depends on", () => {
  const other = { id: "vbb-rt" } as SourceDefinition;

  it("lets the writes of one source through while a row of another is refused for good", async () => {
    const index = new FakeIndex();
    index.refusedSources.add(other.id);
    const sink = new IndexSink(index, silentLogger);
    await sink.sources([other]);
    await start(sink);
    index.calls.length = 0;

    await sink.objects([fetched(1)]);
    await sink.gap(source.id, { start: 0, end: 1 });

    expect([...index.objects.keys()]).toEqual(["object-1"]);
    expect(index.gaps).toHaveLength(1);
    expect(index.calls).toEqual(["objects", "gap"]);
  });

  it("writes the pending source row before a gap of that source", async () => {
    const index = new FakeIndex({ failFirst: 1 });
    const sink = new IndexSink(index, silentLogger);
    await sink.sources([source]);
    index.calls.length = 0;

    await sink.gap(source.id, { start: 0, end: 1 });

    expect(index.calls).toEqual(["sources", "gap"]);
    expect(index.sources.has(source.id)).toBe(true);
  });

  it("keeps a newer run row issued while the older one is being written, one write at a time", async () => {
    const index = new FakeIndex();
    const sink = new IndexSink(index, silentLogger);
    await sink.sources([source]);
    let release = () => {};
    index.gate = new Promise((resolve) => {
      release = resolve;
    });
    const first = sink.run(runRow("running"));
    while (index.runWritesInFlight === 0) await new Promise((resolve) => setImmediate(resolve));
    const second = sink.run(runRow("succeeded"));
    index.gate = null;
    release();
    await Promise.all([first, second]);

    expect(index.runs.get("run-1")?.status).toBe("succeeded");
    expect(index.calls.filter((call) => call === "run")).toHaveLength(2);
    expect(index.maxRunWritesInFlight).toBe(1);
  });
});

describe("IndexSink around a reconcile", () => {
  it("drops the rows pending before a reconcile that ends clean, since the reindex wrote them", async () => {
    const index = new FakeIndex({ down: true });
    const sink = new IndexSink(index, silentLogger);
    await start(sink);
    const reconcile = sink.beginReconcile();
    index.down = false;
    index.sources.add(source.id);
    index.runs.set("run-1", runRow());
    expect(sink.endReconcile(reconcile, "clean")).toBe(true);
    index.calls.length = 0;

    await sink.objects([fetched(1)]);

    expect(index.calls).toEqual(["objects"]);
    expect(sink.dirty).toBe(false);
  });

  it("keeps a row that changed during the reconcile", async () => {
    const index = new FakeIndex({ down: true });
    const sink = new IndexSink(index, silentLogger);
    await start(sink);
    const reconcile = sink.beginReconcile();
    await sink.run(runRow("succeeded"));
    index.down = false;
    index.sources.add(source.id);
    sink.endReconcile(reconcile, "clean");
    index.calls.length = 0;

    await sink.objects([fetched(1)]);

    expect(index.calls).toEqual(["run", "objects"]);
    expect(index.runs.get("run-1")?.status).toBe("succeeded");
  });

  it("stays dirty when a write fails during a reconcile that ends clean", async () => {
    const index = new FakeIndex();
    const sink = new IndexSink(index, silentLogger);
    await start(sink);
    const reconcile = sink.beginReconcile();
    index.down = true;
    await sink.objects([fetched(1)]);

    expect(sink.endReconcile(reconcile, "clean")).toBe(false);
    expect(sink.dirty).toBe(true);
  });

  it("keeps the index dirty after an aborted or failed reconcile", async () => {
    const index = new FakeIndex({ down: true });
    const sink = new IndexSink(index, silentLogger);
    await start(sink);

    expect(sink.endReconcile(sink.beginReconcile(), "aborted")).toBe(false);
    expect(sink.dirty).toBe(true);
    expect(sink.endReconcile(sink.beginReconcile(), "failed")).toBe(false);
    expect(sink.dirty).toBe(true);
  });

  it("an aborted reconcile leaves a clean index clean", () => {
    const sink = new IndexSink(new FakeIndex(), silentLogger);

    expect(sink.endReconcile(sink.beginReconcile(), "aborted")).toBe(true);
    expect(sink.dirty).toBe(false);
  });

  it("reports once that a write succeeded after writes had failed", async () => {
    const index = new FakeIndex({ down: true });
    const sink = new IndexSink(index, silentLogger);
    await start(sink);
    expect(sink.takeRecovered()).toBe(false);
    index.down = false;

    await sink.objects([fetched(1)]);

    expect(sink.takeRecovered()).toBe(true);
    expect(sink.takeRecovered()).toBe(false);
  });
});

describe("IndexSink and the oldest write it could not make", () => {
  const at = (n: number, startedAt: string): FetchRecord => ({ ...fetched(n), startedAt });

  it("remembers the start of the oldest refused object or gap until a clean reconcile", async () => {
    const index = new FakeIndex({ down: true });
    const sink = new IndexSink(index, silentLogger);
    await start(sink);

    await sink.objects([at(2, "2026-11-12T10:00:00.000Z")]);
    await sink.gap(source.id, {
      start: Date.parse("2026-11-11T09:00:00.000Z"),
      end: Date.parse("2026-11-11T10:00:00.000Z"),
    });
    await sink.objects([at(1, "2026-11-13T08:00:00.000Z")]);
    const oldest = sink.unindexedSince;
    sink.endReconcile(sink.beginReconcile(), "failed");
    const afterFailed = sink.unindexedSince;
    index.down = false;
    sink.endReconcile(sink.beginReconcile(), "clean");

    expect(oldest).toBe(Date.parse("2026-11-11T09:00:00.000Z"));
    expect(afterFailed).toBe(oldest);
    expect(sink.unindexedSince).toBeNull();
  });

  it("keeps an older refusal that came during a clean reconcile", async () => {
    const index = new FakeIndex({ down: true });
    const sink = new IndexSink(index, silentLogger);
    await start(sink);
    await sink.objects([at(1, "2026-11-12T10:00:00.000Z")]);

    const ticket = sink.beginReconcile();
    await sink.objects([at(2, "2026-11-10T10:00:00.000Z")]);
    sink.endReconcile(ticket, "clean");

    expect(sink.unindexedSince).toBe(Date.parse("2026-11-10T10:00:00.000Z"));
  });

  it("remembers nothing while every write lands", async () => {
    const sink = new IndexSink(new FakeIndex(), silentLogger);
    await start(sink);

    await sink.objects([fetched(1)]);

    expect(sink.unindexedSince).toBeNull();
  });

  it("starts from the oldest instant a previous process left unindexed", () => {
    const sink = new IndexSink(new FakeIndex(), silentLogger, {
      unindexedSince: Date.parse("2026-11-01T00:00:00.000Z"),
    });

    expect(sink.unindexedSince).toBe(Date.parse("2026-11-01T00:00:00.000Z"));
    expect(sink.dirty).toBe(true);
  });
});

/** An index whose object writes wait until `open` is called, counting how many run at once. */
class SlowIndex extends FakeIndex {
  running = 0;
  mostAtOnce = 0;
  private opened: () => void = () => undefined;
  private readonly lock = new Promise<void>((resolve) => {
    this.opened = resolve;
  });

  open(): void {
    this.opened();
  }

  override async insertObjects(records: readonly FetchRecord[]): Promise<number> {
    this.running += 1;
    this.mostAtOnce = Math.max(this.mostAtOnce, this.running);
    try {
      await this.lock;
      return await super.insertObjects(records);
    } finally {
      this.running -= 1;
    }
  }
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("the detached IndexSink", () => {
  const at = (n: number, iso: string): FetchRecord => ({ ...fetched(n), startedAt: iso });

  it("runs at most two writes at once and writes every queued one in the end", async () => {
    const index = new SlowIndex();
    const sink = new IndexSink(index, silentLogger, { detached: true });
    await start(sink);

    for (let n = 1; n <= 10; n += 1) await sink.objects([fetched(n)]);
    await settle();
    const whileSlow = index.mostAtOnce;
    index.open();

    expect(await sink.drain(5_000)).toBe(true);
    expect(whileSlow).toBe(2);
    expect(index.mostAtOnce).toBe(2);
    expect(index.objects.size).toBe(10);
  });

  it("does not queue objects beyond its limit, and marks the index from the oldest of them", async () => {
    const index = new SlowIndex();
    const sink = new IndexSink(index, silentLogger, { detached: true, queuedObjects: 3 });
    await start(sink);
    await settle();

    for (let n = 1; n <= 5; n += 1) {
      await sink.objects([at(n, `2026-11-1${n}T00:00:00.000Z`)]);
      await settle();
    }
    await sink.objects([at(6, "2026-11-09T00:00:00.000Z")]);
    const unindexed = sink.unindexedSince;
    const dirty = sink.dirty;
    index.open();
    await sink.drain(5_000);

    expect(unindexed).toBe(Date.parse("2026-11-09T00:00:00.000Z"));
    expect(dirty).toBe(true);
    expect(index.objects.size).toBe(5);
  });

  it("logs a failing database at its first failure and at its recovery, with the count", async () => {
    const index = new FakeIndex({ down: true });
    const { logger, lines } = captureLog();
    let now = Date.parse("2026-11-15T01:00:00.000Z");
    const states: unknown[] = [];
    const sink = new IndexSink(index, logger, {
      detached: true,
      now: () => now,
      onChange: (health) => states.push(health),
    });
    await start(sink);
    for (let n = 1; n <= 4; n += 1) await sink.objects([fetched(n)]);
    for (let tick = 0; tick < 50; tick += 1) await settle();
    const failing = states.at(-1);
    now += 60_000;
    index.down = false;
    await sink.objects([fetched(5)]);
    await sink.drain(5_000);

    expect(lines.map((line) => `${line.level} ${line.message}`)).toEqual([
      "warn database index write failed, will reconcile from files",
      "info database index writes recovered",
    ]);
    expect(lines[1]?.fields).toEqual({ failedWrites: 7, failingSince: "2026-11-15T01:00:00.000Z" });
    expect(failing).toMatchObject({
      failingSince: Date.parse("2026-11-15T01:00:00.000Z"),
      failedWrites: 7,
    });
    expect(states.at(-1)).toMatchObject({ failingSince: null, failedWrites: 0 });
  });

  it("gives the queue up at once at the stop while writes are failing, and waits only for those running", async () => {
    class FailingSlowly extends FakeIndex {
      override async insertObjects(): Promise<number> {
        await new Promise((resolve) => setTimeout(resolve, 200));
        throw new Error("timeout exceeded when trying to connect");
      }
    }
    const sink = new IndexSink(new FailingSlowly(), silentLogger, { detached: true });
    await start(sink);
    for (let n = 1; n <= 10; n += 1) {
      await sink.objects([at(n, `2026-11-14T${String(n).padStart(2, "0")}:00:00.000Z`)]);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
    const started = Date.now();

    expect(await sink.drain(5_000)).toBe(false);
    expect(Date.now() - started).toBeLessThan(600);
    expect(sink.unindexedSince).toBe(Date.parse("2026-11-14T01:00:00.000Z"));
  });

  it("marks the writes it gives up at the drain limit as unindexed", async () => {
    const index = new SlowIndex();
    const sink = new IndexSink(index, silentLogger, { detached: true });
    await start(sink);
    await sink.objects([at(1, "2026-11-14T10:00:00.000Z")]);
    await sink.objects([at(2, "2026-11-14T09:00:00.000Z")]);
    await sink.objects([at(3, "2026-11-14T11:00:00.000Z")]);

    expect(await sink.drain(50)).toBe(false);
    expect(sink.unindexedSince).toBe(Date.parse("2026-11-14T09:00:00.000Z"));
    index.open();
  });
});
