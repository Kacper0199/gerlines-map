import { type FetchResult, fetchPayload } from "../fetch/http-fetch.ts";
import { errorMessage } from "../log.ts";
import { backoffForPeriod } from "../policy/backoff.ts";
import { parseRetryAfter, providerPauseMs } from "../policy/retry-after.ts";
import { nextAttemptAt } from "../policy/schedule.ts";
import type { RunnerContext } from "../recorder/source-runner.ts";
import { redactText, redactUrl } from "../redact.ts";
import type { SourceDefinition } from "../sources.ts";
import { STORAGE_FORMAT_VERSION } from "../storage/frame.ts";
import { PayloadStore, type RecordDraft } from "../storage/payload-store.ts";
import { type FetchRecord, isSuccess } from "../storage/sidecar.ts";
import {
  type Ledger,
  restoreLedger,
  SLOW_ANSWER_MS,
  type SweepItem,
  type SweepSpec,
  type SweepView,
  sweepView,
} from "./sweep.ts";

const HOLD_RECHECK_MS = 60_000;
const START_STAGGER_MS = 5_000;

/**
 * A sign that the host is in trouble, not that one document is missing: a network error or timeout, a 429
 * or 5xx, or an answer slower than `SLOW_ANSWER_MS` even when it succeeded.
 */
function hostFailure(record: FetchRecord): boolean {
  if (record.durationMs > SLOW_ANSWER_MS) return true;
  if (record.outcome === "failure") return true;
  if (record.outcome !== "http-error" || record.status === null) return false;
  return record.status === 429 || record.status >= 500;
}

/** Requests an item may cost: one, and one more when it allows a redirect hop. */
function requestsOf(item: SweepItem): number {
  return item.redirectTo && item.redirectTo.length > 0 ? 2 : 1;
}

interface SweepOutcome {
  readonly fetched: number;
  readonly failed: number;
  readonly hostTrouble: boolean;
}

/**
 * Runs a source with a `sweep`: at each slot it plans from recorded state, then fetches the owed items one
 * request at a time, each through the provider gate and the source's lane, following a redirect only one
 * hop and only to a target the item names. A sweep stops at the per-sweep and per-day caps, on the daily
 * byte cap, at its wall time, and after `failStreak` host failures in a row (then it backs off like a failed
 * fetch). Every request is a fetch record in the source's own sidecars, which are all a restart needs:
 * nothing is kept only in memory but the count of retries of the current slot.
 */
export class SweepRunner {
  readonly source: SourceDefinition;
  readonly runId: string;
  private readonly spec: SweepSpec;
  private readonly context: RunnerContext;
  private ledger: Ledger | null = null;
  private store: PayloadStore | null = null;
  private failures = 0;
  private retryAfterMs: number | null = null;
  private lastProblem: string | null = null;
  private retrySlot: number | null = null;
  private retriesUsed = 0;

  constructor(source: SourceDefinition, context: RunnerContext, runId: string) {
    if (!source.sweep) throw new Error(`${source.id} has no sweep`);
    this.source = source;
    this.spec = source.sweep;
    this.context = context;
    this.runId = runId;
  }

  async init(): Promise<void> {
    const now = this.context.clock.now();
    this.ledger = await restoreLedger(
      this.context.root,
      this.source.id,
      now,
      this.spec.lookbackDays,
    );
    this.store = new PayloadStore({
      root: this.context.root,
      source: this.source.id,
      writer: "live",
      period: this.source.segmentPeriod,
      contentType: this.source.contentType,
      last: this.ledger.last,
    });
    this.spec.budget?.seed(this.source.id, this.ledger.requestsByDay());
  }

  async loop(): Promise<void> {
    const { clock, signal } = this.context;
    try {
      let due = await this.firstDue(clock.now());
      while (!signal.aborted) {
        await clock.sleep(due - clock.now(), signal);
        if (signal.aborted) break;
        if (this.held()) {
          due = clock.now() + Math.min(HOLD_RECHECK_MS, this.source.periodMs);
          continue;
        }
        const outcome = await this.sweepSafely();
        this.failures = outcome.hostTrouble ? this.failures + 1 : 0;
        due = await this.dueAfter(outcome, clock.now());
      }
    } catch (error) {
      await this.close().catch((closeError: unknown) => {
        this.context.logger.log("error", "store close failed after the loop failed", {
          source: this.source.id,
          error: redactText(errorMessage(closeError), this.source.secrets),
        });
      });
      throw error;
    }
    await this.close();
  }

  /**
   * After a sweep: the backoff after host trouble; for a periodic source that left items owed in its slot,
   * the next of its retries (30 and 60 minutes later, whatever failed), never later than the next slot.
   */
  async dueAfter(outcome: SweepOutcome, now: number): Promise<number> {
    const next = this.nextDue(now);
    if (outcome.hostTrouble) return next;
    const retry = await this.owedRetryAt(now);
    return retry === null ? next : Math.min(retry, next);
  }

  private async owedRetryAt(now: number): Promise<number | null> {
    const pauses = this.spec.retryOwedAfterMs ?? [];
    if (this.spec.mode !== "periodic" || pauses.length === 0) return null;
    const view = await this.safeView(now);
    if (!view || view.problem !== null || view.owed.length === 0 || view.slotStart === null) {
      return null;
    }
    if (this.retrySlot !== view.slotStart) {
      this.retrySlot = view.slotStart;
      this.retriesUsed = 0;
    }
    const pause = pauses[this.retriesUsed];
    if (pause === undefined) return null;
    this.retriesUsed += 1;
    return now + pause;
  }

  /** The view, or null when planning failed (logged): a failing plan never ends the source. */
  private async safeView(now: number): Promise<SweepView | null> {
    try {
      return await this.view(now);
    } catch (error) {
      this.context.logger.log("error", "sweep plan failed, waiting for the next slot", {
        source: this.source.id,
        error: errorMessage(error),
      });
      return null;
    }
  }

  async close(): Promise<void> {
    await this.store?.close();
  }

  /** The cadence the recorder's mode gives this source now, or null while the mode or the disk holds it. */
  private currentPeriod(): number | null {
    if (this.context.isPaused()) return null;
    return this.context.periodFor ? this.context.periodFor(this.source) : this.source.periodMs;
  }

  private held(): boolean {
    return this.currentPeriod() === null;
  }

  /**
   * Soon when anything is owed now (a sweep cut by a restart resumes), else the next slot; also the next
   * slot when the plan cannot be read at start.
   */
  async firstDue(now: number): Promise<number> {
    const view = await this.safeView(now);
    if (view && view.problem === null && view.owed.length > 0) {
      return now + Math.floor(this.context.random() * START_STAGGER_MS);
    }
    return this.nextDue(now);
  }

  private nextDue(now: number): number {
    const periodMs = this.currentPeriod() ?? this.source.periodMs;
    return nextAttemptAt({
      now,
      periodMs,
      offsetMs: this.source.offsetMs % periodMs,
      jitterMs: this.source.jitterMs,
      failures: this.failures,
      retryAfterMs: this.retryAfterMs,
      backoff: backoffForPeriod(periodMs),
      random: this.context.random,
    });
  }

  private view(now: number): Promise<SweepView> {
    return sweepView(this.source, this.spec, this.requireLedger(), this.context.root, now);
  }

  private async sweepSafely(): Promise<SweepOutcome> {
    try {
      return await this.sweep();
    } catch (error) {
      this.context.logger.log("error", "sweep failed inside the recorder", {
        source: this.source.id,
        error: errorMessage(error),
      });
      return { fetched: 0, failed: 0, hostTrouble: true };
    }
  }

  /** Requests the source may still make today: its own cap, or what its shared budget has left. */
  private room(now: number): number {
    const budget = this.spec.budget;
    const used = budget ? budget.today(now) : this.requireLedger().today(now).requests;
    return Math.max(0, (budget ? budget.maxPerDay : this.spec.maxPerDay) - used);
  }

  /** One sweep: the owed items in plan order, within the caps. */
  async sweep(): Promise<SweepOutcome> {
    this.retryAfterMs = null;
    const { clock, logger } = this.context;
    const view = await this.view(clock.now());
    if (this.reportProblem(view.problem)) return { fetched: 0, failed: 0, hostTrouble: false };
    for (const note of view.notes) {
      logger.log("warn", "sweep input partly unreadable", { source: this.source.id, note });
    }
    const limit = Math.min(this.spec.maxPerSweep, this.room(clock.now()));
    const batch: SweepItem[] = [];
    let cost = 0;
    for (const item of view.owed) {
      if (cost + requestsOf(item) > limit) break;
      batch.push(item);
      cost += requestsOf(item);
    }
    if (batch.length < view.owed.length) {
      logger.log("warn", "sweep capped", {
        source: this.source.id,
        owed: view.owed.length,
        thisSweep: batch.length,
        maxPerSweep: this.spec.maxPerSweep,
        maxPerDay: view.maxPerDay,
      });
    }
    const outcome = await this.fetchBatch(batch);
    if (batch.length > 0 || view.refused > 0) {
      logger.log(outcome.failed > 0 ? "warn" : "info", "sweep done", {
        source: this.source.id,
        candidates: view.candidates,
        owed: view.owed.length,
        fetched: outcome.fetched,
        failed: outcome.failed,
        gaveUp: view.gaveUp,
        refused: view.refused,
        endedOnHostFailures: outcome.hostTrouble,
      });
    }
    return outcome;
  }

  /** Logs a problem when it appears, changes or clears; true while there is one. */
  private reportProblem(problem: string | null): boolean {
    if (problem !== this.lastProblem) {
      const fields = { source: this.source.id, ...(problem ? { problem } : {}) };
      if (problem) this.context.logger.log("warn", "sweep source not running", fields);
      else this.context.logger.log("info", "sweep source running", fields);
      this.lastProblem = problem;
    }
    return problem !== null;
  }

  /** Why the sweep must stop before `item`, or null. */
  private stopBefore(item: SweepItem, startedAt: number): string | null {
    const now = this.context.clock.now();
    if (this.context.signal.aborted || this.held()) return "";
    if (now - startedAt >= this.spec.maxSweepMs) return "sweep stopped at its wall time";
    if (this.requireLedger().today(now).bytes >= this.spec.maxBytesPerDay) {
      return "sweep stopped at the daily byte cap";
    }
    return this.room(now) < requestsOf(item) ? "sweep stopped at the daily request cap" : null;
  }

  private async fetchBatch(batch: readonly SweepItem[]): Promise<SweepOutcome> {
    const { clock, gate, signal } = this.context;
    const startedAt = clock.now();
    let fetched = 0;
    let failed = 0;
    let streak = 0;
    for (const item of batch) {
      const stop = this.stopBefore(item, startedAt);
      if (stop !== null) {
        if (stop) this.context.logger.log("warn", stop, { source: this.source.id, fetched });
        break;
      }
      let record: FetchRecord | null = null;
      const fetch = async () => {
        record = await this.fetchItem(item);
      };
      await gate.run(this.source.provider, signal, fetch, this.source.lane, "sweep");
      const done: FetchRecord | null = record;
      if (!done) continue;
      fetched += 1;
      const trouble = hostFailure(done);
      if (!isSuccess(done)) failed += 1;
      streak = trouble ? streak + 1 : 0;
      if (streak >= this.spec.failStreak) return { fetched, failed, hostTrouble: true };
    }
    return { fetched, failed, hostTrouble: false };
  }

  /** Validators of the last valid answer of this URL: a new NINA version of a known id may come back 304. */
  private conditional(url: string): Record<string, string> {
    const validators = this.requireLedger().validatorsFor(url);
    const headers: Record<string, string> = {};
    if (validators?.etag) headers["if-none-match"] = validators.etag;
    if (validators?.lastModified) headers["if-modified-since"] = validators.lastModified;
    return headers;
  }

  private get(url: string, conditional: Record<string, string>): Promise<FetchResult> {
    return fetchPayload(
      {
        url,
        method: "GET",
        headers: {
          accept: this.spec.accept,
          ...conditional,
          "user-agent": this.context.userAgent,
        },
        redirect: "manual",
        maxBytes: this.source.maxBytes,
        headersTimeoutMs: this.source.headersTimeoutMs,
        totalTimeoutMs: this.source.totalTimeoutMs,
        sink: { kind: "memory" },
      },
      this.context.clock,
      this.context.signal,
    );
  }

  /** The redirect target when it is exactly one the item allows; any other redirect is not followed. */
  private allowedTarget(item: SweepItem, result: FetchResult): string | null {
    if (result.kind !== "response" || result.status < 300 || result.status >= 400) return null;
    const location = result.headers.location;
    if (!location || !item.redirectTo) return null;
    let target: string;
    try {
      target = new URL(location, item.url).toString();
    } catch {
      return null;
    }
    return item.redirectTo.includes(target) ? target : null;
  }

  /**
   * One request for one item, and at most one more to a redirect target the item allows; each answer is
   * recorded whatever it gives. Null only when the recorder is stopping.
   */
  async fetchItem(item: SweepItem): Promise<FetchRecord | null> {
    const conditional = this.conditional(item.url);
    const result = await this.get(item.url, conditional);
    if (result.kind === "failure" && result.reason === "aborted") return null;
    const target = this.allowedTarget(item, result);
    if (target === null) {
      return this.keep(await this.recordResult(item, result, Object.keys(conditional).length > 0));
    }
    const draft = this.draft(item, result);
    await this.keep(
      await this.requireStore().note(
        { ...draft, outcome: "redirect" },
        Date.parse(draft.observedAt),
      ),
    );
    const followed = { ...item, url: target, redirectTo: [] };
    const targetConditional = this.conditional(target);
    const second = await this.get(target, targetConditional);
    if (second.kind === "failure" && second.reason === "aborted") return null;
    return this.keep(
      await this.recordResult(followed, second, Object.keys(targetConditional).length > 0),
    );
  }

  private async keep(record: FetchRecord): Promise<FetchRecord> {
    this.requireLedger().apply(record);
    this.spec.budget?.add(this.source.id, Date.parse(record.observedAt));
    if (record.object) await this.context.index.objects([record]);
    if (!isSuccess(record)) {
      this.context.logger.log("warn", "fetch failed", {
        source: this.source.id,
        url: record.url,
        outcome: record.outcome,
        status: record.status,
        error: record.error,
      });
    }
    return record;
  }

  private draft(item: SweepItem, result: FetchResult): RecordDraft {
    const startedAt = new Date(result.startedAt).toISOString();
    return {
      v: STORAGE_FORMAT_VERSION,
      type: "fetch",
      source: this.source.id,
      run: this.runId,
      writer: "live",
      url: redactUrl(item.url, this.source.secrets),
      method: "GET",
      startedAt,
      observedAt: startedAt,
      durationMs: Math.round(result.durationMs),
      status: result.kind === "response" ? result.status : (result.status ?? null),
      headers: result.headers ?? {},
      ...(item.provenance ? { provenance: item.provenance } : {}),
    };
  }

  private async recordResult(
    item: SweepItem,
    result: FetchResult,
    askedConditionally: boolean,
  ): Promise<FetchRecord> {
    const draft = this.draft(item, result);
    const at = Date.parse(draft.observedAt);
    const store = this.requireStore();
    if (result.kind === "failure") {
      const outcome = result.reason === "too-large" ? "too-large" : "failure";
      return store.note(
        { ...draft, outcome, error: this.redact(`${result.reason}: ${result.message}`) },
        at,
      );
    }
    if (result.status === 304 && askedConditionally) {
      return store.note({ ...draft, outcome: "not-modified" }, at);
    }
    if (result.status >= 200 && result.status < 300 && result.body && result.sha256) {
      const problem = item.check(result.body);
      const stored = problem
        ? { ...draft, outcome: "invalid" as const, error: this.redact(problem) }
        : draft;
      return store.storePayload(stored, result.body, result.sha256, at);
    }
    return store.note({ ...draft, outcome: "http-error", error: this.httpError(result) }, at);
  }

  private httpError(result: FetchResult & { kind: "response" }): string {
    const now = this.context.clock.now();
    if (result.status >= 300 && result.status < 400) {
      return `HTTP ${result.status}: redirect not followed`;
    }
    const retryAfter = parseRetryAfter(result.headers["retry-after"], now);
    if (retryAfter !== null) this.retryAfterMs = Math.max(this.retryAfterMs ?? 0, retryAfter);
    const pause = providerPauseMs(result.status, result.headers["retry-after"], now);
    if (pause !== null) this.context.gate.pause(this.source.provider, pause);
    return `HTTP ${result.status}`;
  }

  private redact(text: string): string {
    return redactText(text, this.source.secrets);
  }

  private requireLedger(): Ledger {
    if (!this.ledger) throw new Error(`${this.source.id}: init() was not called`);
    return this.ledger;
  }

  private requireStore(): PayloadStore {
    if (!this.store) throw new Error(`${this.source.id}: init() was not called`);
    return this.store;
  }
}
