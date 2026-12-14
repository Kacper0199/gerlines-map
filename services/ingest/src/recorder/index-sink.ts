import type { Gap } from "../gaps.ts";
import type { IndexWriter, RunRow } from "../index-db.ts";
import { errorMessage, type Logger } from "../log.ts";
import type { SourceDefinition } from "../sources.ts";
import type { FetchRecord } from "../storage/sidecar.ts";

interface StaleRuns {
  readonly source: string;
  readonly job: string;
  readonly exceptRun: string;
  readonly at: Date;
}

export type ReconcileOutcome = "clean" | "failed" | "aborted";

/** What a reconcile started from: whether the index was dirty, and the rows then waiting to be written. */
export class ReconcileTicket {
  readonly wasDirty: boolean;
  readonly sources: ReadonlyMap<string, SourceDefinition>;
  readonly stale: ReadonlyMap<string, StaleRuns>;
  readonly runs: ReadonlyMap<string, RunRow>;
  readonly unindexedSince: number | null;

  constructor(sink: {
    dirty: boolean;
    sources: ReadonlyMap<string, SourceDefinition>;
    stale: ReadonlyMap<string, StaleRuns>;
    runs: ReadonlyMap<string, RunRow>;
    unindexedSince: number | null;
  }) {
    this.wasDirty = sink.dirty;
    this.sources = new Map(sink.sources);
    this.stale = new Map(sink.stale);
    this.runs = new Map(sink.runs);
    this.unindexedSince = sink.unindexedSince;
  }
}

function dropUnchanged<T>(pending: Map<string, T>, before: ReadonlyMap<string, T>): void {
  for (const [key, row] of before) {
    if (pending.get(key) === row) pending.delete(key);
  }
}

const staleKey = (source: string, job: string) => `${source}\u0000${job}`;

export interface IndexSinkOptions {
  /**
   * Every call returns at once, so no caller (a fetch holding its provider slot) waits for the database:
   * the writes wait in a queue and at most `writesInFlight` run at once; `drain` waits for them.
   */
  readonly detached?: boolean;
  /** Detached writes that run at once (default 2), leaving the rest of the pool to other work. */
  readonly writesInFlight?: number;
  /**
   * Objects waiting beyond this many are not queued: the index is marked dirty from their start, and the
   * reconcile writes them from the files (default 2,000).
   */
  readonly queuedObjects?: number;
  /** The oldest instant a previous process left unindexed, so a restart does not shrink the repair. */
  readonly unindexedSince?: number | null;
  readonly now?: () => number;
  /** Called whenever the oldest unindexed instant or the failing state changes. */
  readonly onChange?: (health: IndexHealth) => void;
}

/** Since when the index is incomplete, and since when its writes fail (with how many), or null. */
export interface IndexHealth {
  readonly unindexedSince: number | null;
  readonly failingSince: number | null;
  readonly failedWrites: number;
}

interface Job {
  readonly objects: number;
  readonly from: number | undefined;
  readonly run: () => Promise<void>;
}

/**
 * The recorder's view of the database: the files are the truth, so a failed index write is logged,
 * marks the index dirty for the next reconcile, and never stops recording. Source, stale run and run
 * rows the database refused are kept and written again before the next write that depends on them
 * (the run of the objects written, the source of a gap), one write per row at a time, so objects and
 * gaps land once the database accepts connections and a row refused for good blocks only its own source.
 */
export class IndexSink {
  readonly index: IndexWriter | null;
  private readonly logger: Logger;
  private readonly pendingSources = new Map<string, SourceDefinition>();
  private readonly pendingStale = new Map<string, StaleRuns>();
  private readonly pendingRuns = new Map<string, RunRow>();
  private readonly inFlight = new Map<string, Promise<void>>();
  private failing = false;
  private recovered = false;
  private isDirty = false;
  private oldestRefused: number | null;
  private failingSince: number | null = null;
  private failedWrites = 0;
  private readonly detached: boolean;
  private readonly writesInFlight: number;
  private readonly maxQueuedObjects: number;
  private readonly now: () => number;
  private readonly onChange: ((health: IndexHealth) => void) | undefined;
  private readonly queue: Job[] = [];
  private queuedObjects = 0;
  private readonly active = new Map<Job, Promise<void>>();
  private overflowing = false;
  private draining = false;

  constructor(index: IndexWriter | null, logger: Logger, options: IndexSinkOptions = {}) {
    this.index = index;
    this.logger = logger;
    this.detached = options.detached ?? false;
    this.writesInFlight = options.writesInFlight ?? 2;
    this.maxQueuedObjects = options.queuedObjects ?? 2_000;
    this.now = options.now ?? Date.now;
    this.onChange = options.onChange;
    this.oldestRefused = options.unindexedSince ?? null;
    this.isDirty = this.oldestRefused !== null;
  }

  /** Since when the index is incomplete and since when its writes fail. */
  get health(): IndexHealth {
    return {
      unindexedSince: this.oldestRefused,
      failingSince: this.failingSince,
      failedWrites: this.failedWrites,
    };
  }

  /**
   * Waits for the detached writes, queued or under way, at most `limitMs`; false when some were left. Those
   * are marked unindexed from their start, so the next reconcile, after a restart too, writes them. While
   * writes are failing the queue is given up at once and only the writes under way are awaited.
   */
  async drain(limitMs: number): Promise<boolean> {
    this.draining = true;
    const deadline = Date.now() + limitMs;
    let complete = true;
    const giveUp = (jobs: readonly Job[]) => {
      for (const job of jobs) this.markUnindexed(job.from);
      complete &&= jobs.length === 0;
    };
    try {
      while (this.active.size > 0 || this.queue.length > 0) {
        if (this.failing && this.queue.length > 0) {
          giveUp(this.queue.splice(0));
          this.queuedObjects = 0;
        }
        const left = deadline - Date.now();
        if (left <= 0) {
          giveUp([...this.active.keys(), ...this.queue.splice(0)]);
          this.queuedObjects = 0;
          return false;
        }
        this.pump();
        if (this.active.size === 0) continue;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), left);
        });
        const settled = Promise.allSettled([...this.active.values()]).then(() => true);
        await Promise.race([settled, late]);
        clearTimeout(timer);
      }
      return complete;
    } finally {
      this.draining = false;
    }
  }

  private submit(job: Job): Promise<void> {
    if (!this.detached) return job.run();
    if (job.objects > 0 && this.queuedObjects + job.objects > this.maxQueuedObjects) {
      this.markUnindexed(job.from);
      if (!this.overflowing) {
        this.overflowing = true;
        this.logger.log("warn", "database index write queue full, the reconcile writes the rest", {
          queuedObjects: this.queuedObjects,
        });
      }
      return Promise.resolve();
    }
    this.queue.push(job);
    this.queuedObjects += job.objects;
    this.pump();
    return Promise.resolve();
  }

  private pump(): void {
    if (this.queue.length === 0) this.overflowing = false;
    if (this.draining && this.failing) return;
    while (this.active.size < this.writesInFlight && this.queue.length > 0) {
      const job = this.queue.shift();
      if (!job) return;
      this.queuedObjects -= job.objects;
      const running = job.run().finally(() => {
        this.active.delete(job);
        this.pump();
      });
      this.active.set(job, running);
    }
  }

  private changed(): void {
    this.onChange?.(this.health);
  }

  private markUnindexed(from: number | undefined): void {
    this.isDirty = true;
    if (from === undefined || !Number.isFinite(from)) return;
    const before = this.oldestRefused;
    this.oldestRefused = Math.min(this.oldestRefused ?? from, from);
    if (this.oldestRefused !== before) this.changed();
  }

  /** Counts a failed write; only the first of a run of failures is logged. */
  private noteFailure(what: string, error: string): void {
    this.isDirty = true;
    this.failedWrites += 1;
    if (!this.failing) {
      this.failing = true;
      this.failingSince = this.now();
      this.logger.log("warn", "database index write failed, will reconcile from files", {
        what,
        error,
      });
    }
    this.changed();
  }

  private noteSuccess(): void {
    if (!this.failing) return;
    this.logger.log("info", "database index writes recovered", {
      failedWrites: this.failedWrites,
      failingSince: new Date(this.failingSince ?? this.now()).toISOString(),
    });
    this.failing = false;
    this.recovered = true;
    this.failingSince = null;
    this.failedWrites = 0;
    this.changed();
  }

  /** A write failed since the last reconcile that left the index clean. */
  get dirty(): boolean {
    return this.isDirty;
  }

  /**
   * The start (epoch ms) of the oldest object or gap whose write failed since a clean reconcile last covered
   * it, or null: the reconcile rewrites the index from that day on, however far back it lies.
   */
  get unindexedSince(): number | null {
    return this.oldestRefused;
  }

  /** Whether a write succeeded after writes had failed, once per recovery. */
  takeRecovered(): boolean {
    const recovered = this.recovered;
    this.recovered = false;
    return recovered;
  }

  beginReconcile(): ReconcileTicket {
    const ticket = new ReconcileTicket({
      dirty: this.isDirty,
      sources: this.pendingSources,
      stale: this.pendingStale,
      runs: this.pendingRuns,
      unindexedSince: this.oldestRefused,
    });
    this.isDirty = false;
    return ticket;
  }

  /**
   * Ends a reconcile; resolves whether the index is clean. A clean reconcile wrote every row that was
   * pending when it began (the reindex reads them from the files), so those rows are dropped unless a
   * newer row replaced them meanwhile; a write that failed during it keeps the index dirty.
   */
  endReconcile(ticket: ReconcileTicket, outcome: ReconcileOutcome): boolean {
    if (outcome === "failed") this.isDirty = true;
    if (outcome === "aborted") this.isDirty ||= ticket.wasDirty;
    if (outcome === "clean") {
      dropUnchanged(this.pendingSources, ticket.sources);
      dropUnchanged(this.pendingStale, ticket.stale);
      dropUnchanged(this.pendingRuns, ticket.runs);
      if (this.oldestRefused !== null && this.oldestRefused === ticket.unindexedSince) {
        this.oldestRefused = null;
        this.changed();
      }
    }
    return !this.isDirty;
  }

  private async settle<T>(
    key: string,
    pending: Map<string, T>,
    id: string,
    write: (row: T) => Promise<unknown>,
  ): Promise<void> {
    for (;;) {
      const running = this.inFlight.get(key);
      if (running) {
        await running;
        continue;
      }
      const row = pending.get(id);
      if (row === undefined) return;
      const attempt = write(row).then(() => {
        if (pending.get(id) === row) pending.delete(id);
      });
      this.inFlight.set(key, attempt);
      try {
        await attempt;
      } finally {
        if (this.inFlight.get(key) === attempt) this.inFlight.delete(key);
      }
    }
  }

  private async writeDependencies(
    index: IndexWriter,
    sourceIds: Iterable<string>,
    runIds: Iterable<string>,
  ): Promise<void> {
    const runs = [...runIds];
    const sources = new Set(sourceIds);
    for (const id of runs) {
      const run = this.pendingRuns.get(id);
      if (run) sources.add(run.source);
    }
    let failure: unknown = null;
    for (const id of sources) {
      await this.settle(`source:${id}`, this.pendingSources, id, (source) =>
        index.upsertSources([source]),
      ).catch((error: unknown) => {
        failure ??= error;
      });
    }
    if (failure) throw failure;
    for (const [key, stale] of [...this.pendingStale]) {
      if (!sources.has(stale.source)) continue;
      await this.settle(`stale:${key}`, this.pendingStale, key, (row) =>
        index.failStaleRuns(row.source, row.job, row.exceptRun, row.at),
      );
    }
    for (const id of runs) {
      await this.settle(`run:${id}`, this.pendingRuns, id, (run) => index.upsertRun(run));
    }
  }

  private async guard(
    what: string,
    dependsOn: { readonly sources?: Iterable<string>; readonly runs?: Iterable<string> },
    write?: (index: IndexWriter) => Promise<unknown>,
    from?: number,
  ): Promise<void> {
    if (!this.index) return;
    try {
      await this.writeDependencies(this.index, dependsOn.sources ?? [], dependsOn.runs ?? []);
      await write?.(this.index);
      this.noteSuccess();
    } catch (error) {
      this.markUnindexed(from);
      this.noteFailure(what, errorMessage(error));
    }
  }

  /** One write per source, so a stop while the database fails gives up the ones not yet started. */
  async sources(sources: readonly SourceDefinition[]): Promise<void> {
    if (!this.index) return;
    for (const source of sources) this.pendingSources.set(source.id, source);
    await Promise.all(
      sources.map((source) =>
        this.submit({
          objects: 0,
          from: undefined,
          run: () => this.guard("sources", { sources: [source.id] }),
        }),
      ),
    );
  }

  run(run: RunRow): Promise<void> {
    if (!this.index) return Promise.resolve();
    this.pendingRuns.set(run.id, run);
    return this.submit({
      objects: 0,
      from: undefined,
      run: () => this.guard("run", { runs: [run.id] }),
    });
  }

  failStaleRuns(source: string, job: string, exceptRun: string, at: Date): Promise<void> {
    if (!this.index) return Promise.resolve();
    this.pendingStale.set(staleKey(source, job), { source, job, exceptRun, at });
    return this.submit({
      objects: 0,
      from: undefined,
      run: () => this.guard("stale runs", { sources: [source] }),
    });
  }

  objects(records: readonly FetchRecord[]): Promise<void> {
    if (!this.index) return Promise.resolve();
    const from = Math.min(...records.map((record) => Date.parse(record.startedAt)));
    return this.submit({
      objects: records.length,
      from,
      run: () =>
        this.guard(
          "objects",
          {
            sources: records.map((record) => record.source),
            runs: records.filter((record) => record.object).map((record) => record.run),
          },
          (index) => index.insertObjects(records),
          from,
        ),
    });
  }

  gap(source: string, gap: Gap): Promise<void> {
    if (!this.index) return Promise.resolve();
    return this.submit({
      objects: 0,
      from: gap.start,
      run: () =>
        this.guard(
          "gap",
          { sources: [source] },
          (index) => index.upsertGap(source, gap),
          gap.start,
        ),
    });
  }

  replaceGaps(source: string, gaps: readonly Gap[], since?: Date): Promise<void> {
    if (!this.index) return Promise.resolve();
    return this.submit({
      objects: 0,
      from: since?.getTime(),
      run: () =>
        this.guard("gaps", { sources: [source] }, (index) =>
          index.replaceGaps(source, gaps, since),
        ),
    });
  }
}
