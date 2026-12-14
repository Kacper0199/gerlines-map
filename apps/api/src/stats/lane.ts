import type { DB } from "@gerlines/db";
import { type Kysely, sql, type Transaction } from "kysely";
import { monotonicNow } from "../monotonic.ts";

/** How long the answer that asked for a read still waits for it, in milliseconds; 0 or less once it no longer does. */
export interface SourcesWait {
  remainingMs(): number;
}

/** A read whose answers had all stopped waiting when its turn came: it was never started. */
export class SourcesNotWaitedError extends Error {
  override readonly name = "SourcesNotWaitedError";
  constructor() {
    super("no answer waits for this sources read any more");
  }
}

/** A read refused because the lane already holds as many as it queues. */
export class SourcesLaneFullError extends Error {
  override readonly name = "SourcesLaneFullError";
  constructor(queued: number) {
    super(`the sources lane holds ${queued} reads already`);
  }
}

export interface LaneRead<T> {
  readonly result: Promise<T>;
  /** Another answer waits for the same read; a read already running keeps the timeout it started with. */
  join(wait: SourcesWait): void;
}

interface Task {
  readonly waits: Set<SourcesWait>;
  readonly work: (timeoutMs: number) => Promise<unknown>;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
}

/** Sources statements running at once in the process: one connection of the statistics pool. */
export const SOURCES_READS_AT_ONCE = 1;
export const SOURCES_QUEUE_MAX = 1_000;
/** A read with less time left than this is not started: no statement answers that fast. */
export const SOURCES_READ_MIN_MS = 20;
/**
 * How long a read may run past the deadline of the answers it started for when no other answer waits for the lane:
 * a statement of two days at half a million stop rows a day finishes in it, and what it reads is kept for the next
 * answer instead of being cancelled.
 */
export const SOURCES_FINISH_MS = 1_500;

export interface ReadLaneOptions {
  readonly size?: number;
  readonly queueMax?: number;
  readonly minimumMs?: number;
  readonly finishMs?: number;
}

/**
 * The one lane every sources read of the statistics goes through, at most `size` statements at once and the others
 * in turn. A read starts only while an answer still waits for it, with the longest time any of them still waits as
 * its statement timeout, so no statement outlives the deadline of the last answer waiting for it while another answer
 * waits behind it; when none does, the read may finish `finishMs` past that deadline and what it reads is kept. A
 * read whose answers have all stopped waiting by its turn is never started.
 */
export class ReadLane {
  private readonly size: number;
  private readonly queueMax: number;
  private readonly minimumMs: number;
  private readonly finishMs: number;
  private readonly queue: Task[] = [];
  private active = 0;

  constructor({
    size = SOURCES_READS_AT_ONCE,
    queueMax = SOURCES_QUEUE_MAX,
    minimumMs = SOURCES_READ_MIN_MS,
    finishMs = SOURCES_FINISH_MS,
  }: ReadLaneOptions = {}) {
    this.size = size;
    this.queueMax = queueMax;
    this.minimumMs = minimumMs;
    this.finishMs = finishMs;
  }

  get running(): number {
    return this.active;
  }

  get queued(): number {
    return this.queue.length;
  }

  read<T>(work: (timeoutMs: number) => Promise<T>, wait: SourcesWait): LaneRead<T> {
    const waits = new Set<SourcesWait>([wait]);
    const result = new Promise<T>((resolve, reject) => {
      if (this.queue.length >= this.queueMax) {
        reject(new SourcesLaneFullError(this.queue.length));
        return;
      }
      this.queue.push({ waits, work, resolve: resolve as (value: unknown) => void, reject });
    });
    this.next();
    return { result, join: (other) => void waits.add(other) };
  }

  /** Whether a read still queued behind `task` is waited for by an answer that does not wait for `task`. */
  private othersWait(task: Task): boolean {
    return this.queue.some((other) =>
      [...other.waits].some(
        (wait) => !task.waits.has(wait) && wait.remainingMs() >= this.minimumMs,
      ),
    );
  }

  private next(): void {
    while (this.active < this.size) {
      const task = this.queue.shift();
      if (!task) return;
      const left = Math.max(...[...task.waits].map((wait) => wait.remainingMs()));
      if (!(left >= this.minimumMs)) {
        task.reject(new SourcesNotWaitedError());
        continue;
      }
      this.active += 1;
      task
        .work(Math.floor(this.othersWait(task) ? left : left + this.finishMs))
        .then(task.resolve, task.reject)
        .finally(() => {
          this.active -= 1;
          this.next();
        });
    }
  }
}

/**
 * A value read through the lane and held `ttlMs` for one key; answers asking while it is read wait on that read. A
 * read that fails, or that no answer waited for, is not held.
 */
export class LaneHeld<T> {
  private readonly lane: ReadLane;
  private readonly load: (timeoutMs: number, key: string) => Promise<T>;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private held: { readonly key: string; readonly at: number; readonly value: T } | null = null;
  private pending: { readonly key: string; readonly read: LaneRead<T> } | null = null;

  constructor(
    lane: ReadLane,
    load: (timeoutMs: number, key: string) => Promise<T>,
    ttlMs: number,
    now: () => number = monotonicNow,
  ) {
    this.lane = lane;
    this.load = load;
    this.ttlMs = ttlMs;
    this.now = now;
  }

  get(wait: SourcesWait, key = ""): Promise<T> {
    const held = this.held;
    if (held && held.key === key && this.now() - held.at < this.ttlMs) {
      return Promise.resolve(held.value);
    }
    const pending = this.pending;
    if (pending && pending.key === key) {
      pending.read.join(wait);
      return pending.read.result;
    }
    const read = this.lane.read((timeoutMs) => this.load(timeoutMs, key), wait);
    const mine = { key, read };
    this.pending = mine;
    read.result.then(
      (value) => {
        this.held = { key, at: this.now(), value };
      },
      () => undefined,
    );
    read.result
      .finally(() => {
        if (this.pending === mine) this.pending = null;
      })
      .catch(() => undefined);
    return read.result;
  }
}

/** Runs `query` in a read transaction whose statements are cancelled after `timeoutMs`. */
export function withStatementTimeout<T>(
  db: Kysely<DB>,
  timeoutMs: number,
  query: (trx: Transaction<DB>) => Promise<T>,
): Promise<T> {
  const ms = String(Math.max(1, Math.floor(timeoutMs)));
  return db.transaction().execute(async (trx) => {
    await sql`SELECT set_config('statement_timeout', ${ms}, true)`.execute(trx);
    return query(trx);
  });
}
