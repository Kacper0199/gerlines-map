import { monotonicNow } from "../monotonic.ts";

/** An answer that went out without its sources block is kept briefly, so the next one can carry the block. */
export const WITHOUT_SOURCES_TTL_MS = 15_000;
export const WITHOUT_SOURCES_CACHE_CONTROL = `public, max-age=${WITHOUT_SOURCES_TTL_MS / 1000}`;

const staleBlocks = new WeakSet<object>();

/** A named client's answer whose sources block was not read even in the whole deadline: it is refused (503). */
export class SourcesLateError extends Error {
  override readonly name = "SourcesLateError";
  constructor() {
    super("the sources block was not read in time");
  }
}

/** Marks a sources block built from days known to have changed since they were read; its answer is kept briefly. */
export function markStale<T extends object>(block: T): T {
  staleBlocks.add(block);
  return block;
}

/**
 * True for an answer kept `WITHOUT_SOURCES_TTL_MS` only: one without its sources block, or with a block built from
 * days known to have changed, read again meanwhile.
 */
export function keptBriefly(body: object): boolean {
  const block = (body as { sources?: unknown }).sources;
  return typeof block !== "object" || block === null || staleBlocks.has(block);
}

export interface StatsCacheOptions {
  readonly maxEntries?: number;
  readonly now?: () => number;
}

interface Entry {
  readonly expiresAt: number;
  readonly value: Promise<unknown>;
}

/**
 * Answers kept in process for a while, keyed by route and query. Concurrent requests for the same
 * key share one database read; a failed read is dropped at once so the next request retries.
 * The oldest entry goes first when the cache is full.
 */
export class StatsCache {
  private readonly entries = new Map<string, Entry>();
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor({ maxEntries = 500, now = monotonicNow }: StatsCacheOptions = {}) {
    this.maxEntries = maxEntries;
    this.now = now;
  }

  get size(): number {
    return this.entries.size;
  }

  /** True while an unexpired answer, or a read still running, is held for `key`. */
  holds(key: string): boolean {
    const found = this.entries.get(key);
    return found !== undefined && found.expiresAt > this.now();
  }

  /** Keeps the answer of `key` for at most `ttlMs` from now, as for an answer that went out without its sources. */
  shorten(key: string, ttlMs: number): void {
    const found = this.entries.get(key);
    const until = this.now() + ttlMs;
    if (found && found.expiresAt > until) this.entries.set(key, { ...found, expiresAt: until });
  }

  /** Reads `key` again whatever is held, and holds the new answer in place of the old one. */
  reload<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    this.entries.delete(key);
    return this.read(key, ttlMs, load);
  }

  read<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const found = this.entries.get(key);
    if (found && found.expiresAt > this.now()) return found.value as Promise<T>;
    if (found) this.entries.delete(key);
    const value = load();
    this.entries.set(key, { expiresAt: this.now() + ttlMs, value });
    value.catch(() => {
      if (this.entries.get(key)?.value === value) this.entries.delete(key);
    });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    return value;
  }
}
