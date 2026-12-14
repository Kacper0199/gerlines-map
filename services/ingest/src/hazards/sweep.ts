import { utcDate } from "../clock.ts";
import { slotAfter } from "../policy/schedule.ts";
import type { SourceDefinition } from "../sources.ts";
import type { LastObject } from "../storage/payload-store.ts";
import { listSidecars, readFetchRecords } from "../storage/reader.ts";
import { type FetchRecord, isSuccess } from "../storage/sidecar.ts";

const DAY_MS = 86_400_000;

/** One document a sweep may fetch. */
export interface SweepItem {
  readonly url: string;
  /** Where the URL came from, kept on its fetch records; part of the item's identity. */
  readonly provenance?: string;
  /** When the item was first seen (a follower's parent payload or the file's own time), for staleness. */
  readonly since: number | null;
  /** Why a body is not the document this item names, or null. */
  readonly check: (body: Buffer) => string | null;
  /**
   * The only URLs a redirect of this item may lead to, derived from the item itself (NINA serves the detail
   * of a cancelled warning from its archive); one hop is followed when the target equals one exactly.
   */
  readonly redirectTo?: readonly string[];
}

/** What a sweep could fetch now, derived from recorded state and configuration, never from memory. */
export interface SweepPlan {
  /** Why the source cannot run (not configured, or its input cannot be read); it then fetches nothing. */
  readonly problem: string | null;
  readonly items: readonly SweepItem[];
  /** Ids or names seen in the input that failed their pattern and were never turned into a URL. */
  readonly refused: number;
  /** Input that could not be read (a damaged parent segment); the rest of the plan stands. */
  readonly notes?: readonly string[];
}

export interface SweepPlanInput {
  readonly root: string;
  readonly now: number;
}

/**
 * A source that fetches many documents a run. `follow`: each item once (a NINA detail, a DWD DIFF file),
 * with at most `maxAttempts` failed tries, the items derived from another source's recorded payloads.
 * `periodic`: each item once in every slot of the period (a 10-minute observation file), resumed after a
 * restart within the slot, asked conditionally on its last valid answer.
 */
export interface SweepSpec {
  readonly mode: "follow" | "periodic";
  readonly plan: (input: SweepPlanInput) => Promise<SweepPlan>;
  readonly accept: string;
  readonly maxPerSweep: number;
  /** Requests a UTC day: of this source, or of all sources of `budget` together when it is set. */
  readonly maxPerDay: number;
  /** A daily count shared by several sources (the four observation groups). */
  readonly budget?: SharedBudget;
  readonly maxBytesPerDay: number;
  readonly maxAttempts: number;
  /**
   * Failures of the host in a row that end a sweep: network errors, timeouts, 429, 5xx, and answers slower
   * than `SLOW_ANSWER_MS`.
   */
  readonly failStreak: number;
  /** Wall time after which a sweep stops; what it still owes waits for the next sweep. */
  readonly maxSweepMs: number;
  /** For `periodic`: the pauses after which a sweep that left items owed in its slot asks them again. */
  readonly retryOwedAfterMs?: readonly number[];
  /** Days of the source's own fetch records read back at start and by status. */
  readonly lookbackDays: number;
  /**
   * When status calls the source stale: `follow`, an owed item waited this long since it was seen;
   * `periodic`, items are still owed this long after their slot began.
   */
  readonly owedStaleMs: number;
}

/** An answer slower than this counts toward the host's failure streak, even when it succeeds. */
export const SLOW_ANSWER_MS = 10_000;

/**
 * A count of requests per UTC day shared by several sources in one process, seeded from each source's own
 * records at start, so a site list replaced during the day cannot raise what the group may ask.
 */
export class SharedBudget {
  readonly maxPerDay: number;
  readonly sources: readonly string[];
  private readonly days = new Map<string, Map<string, number>>();

  constructor(maxPerDay: number, sources: readonly string[]) {
    this.maxPerDay = maxPerDay;
    this.sources = sources;
  }

  seed(source: string, counts: ReadonlyMap<string, number>): void {
    for (const [day, requests] of counts) {
      const sources = this.days.get(day) ?? new Map<string, number>();
      sources.set(source, requests);
      this.days.set(day, sources);
    }
  }

  add(source: string, at: number): void {
    const day = utcDate(at);
    const sources = this.days.get(day) ?? new Map<string, number>();
    sources.set(source, (sources.get(source) ?? 0) + 1);
    this.days.set(day, sources);
  }

  today(now: number): number {
    let total = 0;
    for (const requests of this.days.get(utcDate(now))?.values() ?? []) total += requests;
    return total;
  }
}

export interface ItemState {
  readonly successAt: number | null;
  readonly failures: number;
}

interface Validators {
  readonly etag: string | null;
  readonly lastModified: string | null;
}

interface DayCount {
  requests: number;
  bytes: number;
}

const NO_STATE: ItemState = { successAt: null, failures: 0 };

export function itemKey(url: string, provenance: string | undefined): string {
  return provenance ? `${provenance} ${url}` : url;
}

/**
 * What a sweep source has done, folded from its own fetch records in time order: per item the latest
 * success and the failures after it, per URL the validators of the last valid answer (an invalid body
 * drops them, so no conditional request rests on an error page), and the requests and bytes per UTC day.
 */
export class Ledger {
  private readonly items = new Map<string, ItemState>();
  private readonly validators = new Map<string, Validators>();
  private readonly days = new Map<string, DayCount>();
  private lastObject: LastObject | null = null;

  apply(record: FetchRecord): void {
    const at = Date.parse(record.observedAt);
    if (record.outcome !== "redirect") this.applyItem(record, at);
    this.applyValidators(record);
    if (record.sha256 && (record.object || record.sameAs)) {
      this.lastObject = { sha256: record.sha256, key: record.object?.key ?? record.sameAs ?? "" };
    }
    const day = this.days.get(utcDate(at)) ?? { requests: 0, bytes: 0 };
    day.requests += 1;
    day.bytes += record.object ? (record.bytes ?? 0) : 0;
    this.days.set(utcDate(at), day);
  }

  /** A followed redirect is neither done nor failed: the fetch of its target, recorded next, decides. */
  private applyItem(record: FetchRecord, at: number): void {
    const key = itemKey(record.url, record.provenance);
    const previous = this.items.get(key) ?? NO_STATE;
    this.items.set(
      key,
      isSuccess(record)
        ? { successAt: Math.max(previous.successAt ?? at, at), failures: 0 }
        : { successAt: previous.successAt, failures: previous.failures + 1 },
    );
  }

  private applyValidators(record: FetchRecord): void {
    if (record.outcome === "invalid") {
      this.validators.delete(record.url);
    } else if (record.outcome === "stored" || record.outcome === "unchanged") {
      this.validators.set(record.url, {
        etag: record.headers.etag ?? null,
        lastModified: record.headers["last-modified"] ?? null,
      });
    }
  }

  /** The item at its own URL and at the redirect targets it allows: done if any is, failures summed. */
  state(item: Pick<SweepItem, "url" | "provenance" | "redirectTo">): ItemState {
    const states = [item.url, ...(item.redirectTo ?? [])].map(
      (url) => this.items.get(itemKey(url, item.provenance)) ?? NO_STATE,
    );
    const done = states.flatMap((state) => (state.successAt === null ? [] : [state.successAt]));
    return done.length > 0
      ? { successAt: Math.max(...done), failures: 0 }
      : { successAt: null, failures: states.reduce((sum, state) => sum + state.failures, 0) };
  }

  validatorsFor(url: string): Validators | null {
    return this.validators.get(url) ?? null;
  }

  today(now: number): Readonly<DayCount> {
    return this.days.get(utcDate(now)) ?? { requests: 0, bytes: 0 };
  }

  /** Requests per UTC day, to seed a shared budget. */
  requestsByDay(): Map<string, number> {
    return new Map([...this.days].map(([day, count]) => [day, count.requests]));
  }

  get last(): LastObject | null {
    return this.lastObject;
  }
}

/** The live fetch records of a source from `days` days before `now` on, oldest first. */
export async function ownRecords(
  root: string,
  source: string,
  now: number,
  days: number,
): Promise<FetchRecord[]> {
  const sidecars = (await listSidecars(root, source, utcDate(now - days * DAY_MS))).filter(
    (file) => !file.path.includes(".backfill.") && !file.path.includes(".archive."),
  );
  const records = (await readFetchRecords(root, sidecars)).filter(
    (record) => record.writer === "live",
  );
  return records.sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt));
}

export async function restoreLedger(
  root: string,
  source: string,
  now: number,
  days: number,
): Promise<Ledger> {
  const ledger = new Ledger();
  for (const record of await ownRecords(root, source, now, days)) ledger.apply(record);
  return ledger;
}

/** The start of the slot of the period that holds `now`. */
export function slotStart(now: number, periodMs: number, offsetMs: number): number {
  return slotAfter(now, periodMs, offsetMs % periodMs) - periodMs;
}

export interface SweepView {
  readonly problem: string | null;
  readonly candidates: number;
  readonly done: number;
  readonly owed: readonly SweepItem[];
  readonly oldestOwedSince: number | null;
  readonly gaveUp: number;
  readonly refused: number;
  readonly maxPerDay: number;
  readonly slotStart: number | null;
  readonly notes: readonly string[];
}

function isOwed(
  spec: SweepSpec,
  state: ItemState,
  slot: number | null,
): "done" | "owed" | "gave-up" {
  if (spec.mode === "periodic") {
    return state.successAt !== null && slot !== null && state.successAt >= slot ? "done" : "owed";
  }
  if (state.successAt !== null) return "done";
  return state.failures >= spec.maxAttempts ? "gave-up" : "owed";
}

/** The plan of a sweep source at `now` held against its ledger: what is done, owed and given up. */
export async function sweepView(
  source: SourceDefinition,
  spec: SweepSpec,
  ledger: Ledger,
  root: string,
  now: number,
): Promise<SweepView> {
  const plan = await spec.plan({ root, now });
  const slot = spec.mode === "periodic" ? slotStart(now, source.periodMs, source.offsetMs) : null;
  const owed: SweepItem[] = [];
  let done = 0;
  let gaveUp = 0;
  for (const item of plan.problem ? [] : plan.items) {
    const verdict = isOwed(spec, ledger.state(item), slot);
    if (verdict === "done") done += 1;
    else if (verdict === "gave-up") gaveUp += 1;
    else owed.push(item);
  }
  const since = owed.flatMap((item) => (item.since === null ? [] : [item.since]));
  return {
    problem: plan.problem,
    candidates: plan.problem ? 0 : plan.items.length,
    done,
    owed,
    oldestOwedSince: since.length > 0 ? Math.min(...since) : null,
    gaveUp,
    refused: plan.refused,
    maxPerDay: spec.maxPerDay,
    slotStart: slot,
    notes: plan.notes ?? [],
  };
}

export interface SweepSummary {
  readonly mode: SweepSpec["mode"];
  readonly problem: string | null;
  readonly candidates: number;
  readonly done: number;
  readonly owed: number;
  readonly oldestOwedSeconds: number | null;
  readonly gaveUp: number;
  readonly refused: number;
  readonly todayRequests: number;
  /** For a source with a shared budget: the requests of all its sources today, against `maxPerDay`. */
  readonly sharedRequests: number | null;
  readonly sharedBy: number | null;
  readonly todayBytes: number;
  readonly maxPerDay: number;
  readonly maxBytesPerDay: number;
  readonly slotStart: string | null;
  /** For `periodic`: how long the slot has run, for the owed-items staleness. */
  readonly slotAgeSeconds: number | null;
  readonly notes: readonly string[];
}

async function sharedToday(budget: SharedBudget, root: string, now: number): Promise<number> {
  let total = 0;
  for (const source of budget.sources) {
    total += (await restoreLedger(root, source, now, 1)).today(now).requests;
  }
  return total;
}

/** The sweep part of `recorder status`, from the recordings and configuration alone. */
export async function sweepSummary(
  source: SourceDefinition,
  spec: SweepSpec,
  root: string,
  now: number,
): Promise<SweepSummary> {
  const ledger = await restoreLedger(root, source.id, now, spec.lookbackDays);
  const view = await sweepView(source, spec, ledger, root, now);
  const today = ledger.today(now);
  return {
    mode: spec.mode,
    problem: view.problem,
    candidates: view.candidates,
    done: view.done,
    owed: view.owed.length,
    oldestOwedSeconds:
      view.oldestOwedSince === null ? null : Math.round((now - view.oldestOwedSince) / 1000),
    gaveUp: view.gaveUp,
    refused: view.refused,
    todayRequests: today.requests,
    sharedRequests: spec.budget ? await sharedToday(spec.budget, root, now) : null,
    sharedBy: spec.budget ? spec.budget.sources.length : null,
    todayBytes: today.bytes,
    maxPerDay: view.maxPerDay,
    maxBytesPerDay: spec.maxBytesPerDay,
    slotStart: view.slotStart === null ? null : new Date(view.slotStart).toISOString(),
    slotAgeSeconds: view.slotStart === null ? null : Math.round((now - view.slotStart) / 1000),
    notes: view.notes,
  };
}
