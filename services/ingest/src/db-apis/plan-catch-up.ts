import type { Clock } from "../clock.ts";
import { parseRetryAfter } from "../policy/retry-after.ts";
import { listSidecars, readFetchRecords } from "../storage/reader.ts";
import { type FetchRecord, isSuccess } from "../storage/sidecar.ts";
import { berlinPlanSlot, irisTimeToIso } from "./berlin-time.ts";
import { IRIS_PLAN_AHEAD_HOURS } from "./limits.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The `provenance` of a catch-up request's sidecar line, which tells it from the regular poll's. */
export const PLAN_CATCH_UP_PROVENANCE = "plan-catch-up";

export function isCatchUpRecord(record: FetchRecord): boolean {
  return record.provenance === PLAN_CATCH_UP_PROVENANCE;
}

/**
 * Whether a record is a failure of its source for the back-off and the status: every failed regular fetch, and a
 * failed catch-up request only when the provider asked us to slow down (a 429, or a readable `Retry-After` such as
 * a 503 sends). A 404 for an hour DB no longer serves is expected and is the catch-up's own business.
 */
export function countsAsFailure(record: FetchRecord): boolean {
  if (isSuccess(record)) return false;
  if (!isCatchUpRecord(record)) return true;
  const retryAfter = parseRetryAfter(record.headers["retry-after"], Date.parse(record.startedAt));
  return record.status === 429 || retryAfter !== null;
}

/**
 * How far back DB Timetables serves a plan hour, counted from the start of the current hour. Probed on
 * 2026-11-13 at Frankfurt(Main)Hbf: at 06:04 to 06:06 German time every hour from 17:00 the day before was
 * served, 16:00 and older answered 404 with an empty body; 17:00 was still served at 06:59:20 and 07:00:45 and
 * answered 404 at 07:03:30, so an hour goes in the first minutes of the hour that begins 14 hours after it.
 */
export const IRIS_PLAN_SERVED_HOURS_BACK = 13;

/** Answers of one plan hour that were neither its timetable nor a 404 before the catch-up gives the hour up. */
export const PLAN_CATCH_UP_TRIES = 3;

/** HTTP statuses that say DB no longer serves an hour: recorded once, never asked again. */
const NOT_AVAILABLE = new Set([404, 410]);

/**
 * How old an hour must be when DB answers 404 or 410 for it before that answer is taken as the hour having left
 * DB's window. DB serves an hour for 14 hours after it began; a 404 for a younger hour is something else (a
 * transient error) and counts as one of the hour's tries, so a short run of them cannot write off a backlog.
 */
export const NOT_AVAILABLE_FROM_AGE_MS = 12 * HOUR;

function slotInstantOf(record: FetchRecord): number | null {
  const key = recordedSlot(record);
  const iso = key === null ? null : slotInstant(key);
  return iso === null ? null : Date.parse(iso);
}

/** A 404 or 410 for an hour that was 12 hours old or more when it was asked: DB no longer serves it. */
export function notAvailableForGood(record: FetchRecord): boolean {
  if (record.status === null || !NOT_AVAILABLE.has(record.status)) return false;
  const hour = slotInstantOf(record);
  return hour !== null && Date.parse(record.startedAt) - hour >= NOT_AVAILABLE_FROM_AGE_MS;
}

/** Failures that say nothing about the hour itself: no answer, a time-out, the rate limit, a server error. */
function saysNothingAboutTheHour(record: FetchRecord): boolean {
  if (record.outcome === "failure") return true;
  const status = record.status ?? 0;
  return status === 408 || status === 429 || status >= 500;
}

export interface OwedPlan {
  /** The start of the hour (epoch ms); the hour is German local time in the URL. */
  readonly hour: number;
  readonly url: string;
}

export interface OwedPlanInput {
  /** The plan source's own records of the last days, in any order. */
  readonly records: readonly FetchRecord[];
  readonly now: number;
  /** The source's slot within the hour: the regular poll asks the plan of `IRIS_PLAN_AHEAD_HOURS` later. */
  readonly offsetMs: number;
  readonly planUrl: (hourStart: number) => string;
}

const PLAN_PATH = /\/plan\/\d{7}\/(\d{6})\/(\d{2})$/;

function slotKey(hourStart: number): string {
  const slot = berlinPlanSlot(hourStart);
  return `${slot.date}/${slot.hour}`;
}

function recordedSlot(record: FetchRecord): string | null {
  const match = PLAN_PATH.exec(record.url);
  return match ? `${match[1]}/${match[2]}` : null;
}

/**
 * Per plan hour (`YYMMDD/HH`): whether it is done (stored, or a 404 or 410 once it was 12 hours old), else how many
 * answers spoke of it.
 */
function answeredHours(records: readonly FetchRecord[]): {
  readonly done: ReadonlySet<string>;
  readonly tries: ReadonlyMap<string, number>;
} {
  const done = new Set<string>();
  const tries = new Map<string, number>();
  for (const record of records) {
    const key = recordedSlot(record);
    if (key === null) continue;
    if (isSuccess(record) || notAvailableForGood(record)) {
      done.add(key);
    } else if (!saysNothingAboutTheHour(record)) {
      tries.set(key, (tries.get(key) ?? 0) + 1);
    }
  }
  return { done, tries };
}

/**
 * The plan hours a source owes at `now`, oldest first, so the hour that leaves DB's window soonest is asked first
 * (newest first lost 100 of the hours owed after a simulated sleep of 12 hours, this order none): every hour whose
 * regular poll came due (the poll in the hour `IRIS_PLAN_AHEAD_HOURS` before it, at the source's offset) and that DB
 * still serves, with no stored answer, no 404 or 410, and fewer than `PLAN_CATCH_UP_TRIES` answers that were
 * neither. Derived from the records alone, so a restart owes what the run before it owed.
 */
export function owedPlanHours(input: OwedPlanInput): OwedPlan[] {
  const { done, tries } = answeredHours(input.records);
  const currentHour = Math.floor(input.now / HOUR) * HOUR;
  const oldest = currentHour - IRIS_PLAN_SERVED_HOURS_BACK * HOUR;
  const lastPollSlot = Math.floor((input.now - input.offsetMs) / HOUR) * HOUR + input.offsetMs;
  const newest = Math.floor(lastPollSlot / HOUR) * HOUR + IRIS_PLAN_AHEAD_HOURS * HOUR;
  const owed: OwedPlan[] = [];
  const seen = new Set<string>();
  for (let hour = oldest; hour <= newest; hour += HOUR) {
    const key = slotKey(hour);
    if (seen.has(key)) continue;
    seen.add(key);
    if (done.has(key) || (tries.get(key) ?? 0) >= PLAN_CATCH_UP_TRIES) continue;
    owed.push({ hour, url: input.planUrl(hour) });
  }
  return owed;
}

/** The live records of a source from the UTC day before the oldest hour DB serves on. */
export async function recentRecords(
  root: string,
  source: string,
  now: number,
): Promise<FetchRecord[]> {
  const since = new Date(now - (IRIS_PLAN_SERVED_HOURS_BACK + IRIS_PLAN_AHEAD_HOURS) * HOUR - DAY)
    .toISOString()
    .slice(0, 10);
  const sidecars = (await listSidecars(root, source, since)).filter(
    (file) => !file.path.includes(".backfill.") && !file.path.includes(".archive."),
  );
  return (await readFetchRecords(root, sidecars)).filter((record) => record.writer === "live");
}

export interface CatchUpStatus {
  /** Plan hours owed now, and the newest and oldest of them (UTC start of the German hour). */
  readonly owed: number;
  readonly newestOwed: string | null;
  readonly oldestOwed: string | null;
  /** Plan hours a catch-up request found not available (404 or 410) among the records read, and the newest. */
  readonly notAvailable: number;
  readonly newestNotAvailable: string | null;
}

function slotInstant(key: string): string | null {
  return irisTimeToIso(`${key.replace("/", "")}00`);
}

/** What a plan source's catch-up owes now and what it found DB no longer serves, for the status. */
export function catchUpStatus(
  records: readonly FetchRecord[],
  owed: readonly OwedPlan[],
): CatchUpStatus {
  const gone = new Set<string>();
  for (const record of records) {
    if (!isCatchUpRecord(record) || record.status === null) continue;
    const key = recordedSlot(record);
    if (key !== null && notAvailableForGood(record)) gone.add(key);
  }
  const goneHours = [...gone].flatMap((key) => slotInstant(key) ?? []).sort();
  const hours = owed.map((item) => item.hour);
  return {
    owed: owed.length,
    newestOwed: hours.length > 0 ? new Date(Math.max(...hours)).toISOString() : null,
    oldestOwed: hours.length > 0 ? new Date(Math.min(...hours)).toISOString() : null,
    notAvailable: gone.size,
    newestNotAvailable: goneHours.at(-1) ?? null,
  };
}

export interface CatchUpPacing {
  /** Between two catch-up requests while the lane is quiet. */
  readonly spacingMs: number;
  /** After a catch-up request that waited longer than `quietWaitMs` to be admitted: the lane is busy. */
  readonly coolDownMs: number;
  readonly quietWaitMs: number;
}

/**
 * At most one catch-up request every 12 s (5 a minute, the bucket's 40 less the lane's 35); one that waited more
 * than a token (1.5 s) for admission had full changes or plans queued before it, and the next waits 20 s. Chosen
 * on the lane simulation of a seven-hour sleep (`recorder/iris-cold-start.test.ts`): 700 plans in about 3.2 hours
 * at 3.7 a minute; shorter spacings meet more queues and finish later, longer ones leave hours unasked for longer.
 */
export const IRIS_CATCH_UP_PACING: CatchUpPacing = {
  spacingMs: 12_000,
  coolDownMs: 20_000,
  quietWaitMs: 1_600,
};

export interface CatchUpGrant {
  /** Says how long the granted request waited to be admitted by the gate; frees the turn. */
  done(admissionWaitMs: number): void;
}

interface Waiter {
  readonly priority: number;
  readonly seq: number;
  readonly until: number;
  readonly signal: AbortSignal;
  readonly resolve: (grant: CatchUpGrant | null) => void;
}

/**
 * Hands out turns for catch-up requests to every plan source of one process: one request at a time, spaced, the
 * waiter with the highest priority first (`catchUpPlans` gives the oldest hour the highest) and the earliest of
 * equals. A turn is null when the waiter's `until` passes (its next regular poll) or its signal aborts, so the
 * regular polls never wait for it.
 */
export class CatchUpPacer {
  private readonly pacing: CatchUpPacing;
  private waiters: Waiter[] = [];
  private seq = 0;
  private granted = false;
  private nextAt = Number.NEGATIVE_INFINITY;
  private pumping = false;
  private wake: AbortController | null = null;

  constructor(pacing: CatchUpPacing = IRIS_CATCH_UP_PACING) {
    this.pacing = pacing;
  }

  get waiting(): number {
    return this.waiters.length;
  }

  turn(
    clock: Clock,
    priority: number,
    until: number,
    signal: AbortSignal,
  ): Promise<CatchUpGrant | null> {
    if (signal.aborted || clock.now() >= until) return Promise.resolve(null);
    return new Promise((resolve) => {
      const onAbort = () => this.wake?.abort();
      signal.addEventListener("abort", onAbort, { once: true });
      this.waiters.push({
        priority,
        seq: this.seq++,
        until,
        signal,
        resolve: (grant) => {
          signal.removeEventListener("abort", onAbort);
          resolve(grant);
        },
      });
      this.kick(clock);
    });
  }

  private kick(clock: Clock): void {
    this.wake?.abort();
    if (!this.pumping) void this.pump(clock);
  }

  private grant(clock: Clock): CatchUpGrant {
    this.granted = true;
    let open = true;
    return {
      done: (admissionWaitMs) => {
        if (!open) return;
        open = false;
        this.granted = false;
        const quiet = admissionWaitMs <= this.pacing.quietWaitMs;
        this.nextAt = clock.now() + (quiet ? this.pacing.spacingMs : this.pacing.coolDownMs);
        this.kick(clock);
      },
    };
  }

  private dropExpired(now: number): void {
    const kept: Waiter[] = [];
    for (const waiter of this.waiters) {
      if (waiter.signal.aborted || now >= waiter.until) waiter.resolve(null);
      else kept.push(waiter);
    }
    this.waiters = kept;
  }

  private async pump(clock: Clock): Promise<void> {
    this.pumping = true;
    try {
      for (;;) {
        this.dropExpired(clock.now());
        if (this.waiters.length === 0) return;
        const now = clock.now();
        if (!this.granted && now >= this.nextAt) {
          const best = this.waiters.reduce((first, waiter) =>
            waiter.priority > first.priority ||
            (waiter.priority === first.priority && waiter.seq < first.seq)
              ? waiter
              : first,
          );
          this.waiters = this.waiters.filter((waiter) => waiter !== best);
          best.resolve(this.grant(clock));
          continue;
        }
        const firstExpiry = Math.min(...this.waiters.map((waiter) => waiter.until));
        const wakeAt = this.granted ? firstExpiry : Math.min(firstExpiry, this.nextAt);
        this.wake = new AbortController();
        await clock.sleep(wakeAt - now, this.wake.signal);
        this.wake = null;
      }
    } finally {
      this.pumping = false;
    }
  }
}

export interface CatchUpAnswer {
  /** How long the request waited for admission at the gate. */
  readonly waitedMs: number;
  /**
   * `served`: DB answered with the hour's timetable; `not-available`: a 404 or 410 for an hour 12 hours old or more,
   * DB no longer serves it; `missing`: a 404 or 410 for a younger hour, one of its tries; `failed`: anything else, a
   * time-out, a 429, a 5xx or a `Retry-After` among them, or no request at all.
   */
  readonly answer: "served" | "not-available" | "missing" | "failed";
}

/** What a catch-up request's record says for the turn; null when no request was made. */
export function catchUpAnswer(record: FetchRecord | null): CatchUpAnswer["answer"] {
  if (record === null) return "failed";
  if (isSuccess(record)) return "served";
  if (countsAsFailure(record)) return "failed";
  if (notAvailableForGood(record)) return "not-available";
  return record.status !== null && NOT_AVAILABLE.has(record.status) ? "missing" : "failed";
}

/**
 * Young 404s in a row that end a source's turn. One is a station whose window is shorter than DB's usual 14 hours
 * (its hours from that age to 12 hours answer 404 at the head of every turn) or a passing error, and the turn goes
 * on to the hours after it; a run of them says DB answers 404 for everything just now.
 */
export const MISSING_IN_A_ROW_ENDING_A_TURN = 3;

export interface CatchUpRun {
  readonly owed: readonly OwedPlan[];
  readonly pacer: CatchUpPacer;
  readonly clock: Clock;
  /** The source's next regular poll: the catch-up gives way to it. */
  readonly until: number;
  readonly signal: AbortSignal;
  /** True while the recorder holds the source back (disk floor, mode). */
  readonly held: () => boolean;
  /** One request through the gate. */
  readonly fetch: (url: string) => Promise<CatchUpAnswer>;
}

/**
 * Asks the owed plan hours of one source in their order (oldest first, from `owedPlanHours`), each on its own turn
 * of the pacer with the oldest hour first among all sources, until they are done, its next regular poll comes, the
 * recorder holds it back, or a request fails. An hour DB no longer serves (404 or 410, recorded once) does not end
 * the turn, since the newer hours after it are still served; any other failure does. What is left is owed again
 * after the next regular poll, read afresh from the records. Returns the number of requests sent.
 */
export async function catchUpPlans(run: CatchUpRun): Promise<number> {
  let sent = 0;
  let missingInARow = 0;
  for (const item of run.owed) {
    if (run.signal.aborted || run.held()) break;
    const grant = await run.pacer.turn(run.clock, -item.hour, run.until, run.signal);
    if (!grant) break;
    if (run.held()) {
      grant.done(0);
      break;
    }
    let waitedMs = Number.POSITIVE_INFINITY;
    let answer: CatchUpAnswer["answer"] = "failed";
    try {
      ({ waitedMs, answer } = await run.fetch(item.url));
      sent += 1;
    } finally {
      grant.done(waitedMs);
    }
    if (answer === "failed") break;
    missingInARow = answer === "missing" ? missingInARow + 1 : 0;
    if (missingInARow >= MISSING_IN_A_ROW_ENDING_A_TURN) break;
  }
  return sent;
}

export interface PlanCatchUpSpec {
  readonly pacer: CatchUpPacer;
  /** The plan hours this source owes at `now`, read from its sidecars under `root`. */
  owed(root: string, source: string, now: number): Promise<OwedPlan[]>;
}

/** The catch-up of one plan source: what it owes from its sidecars, its turns from the process's pacer. */
export function planCatchUp(
  offsetMs: number,
  planUrl: (hourStart: number) => string,
  pacer: CatchUpPacer,
): PlanCatchUpSpec {
  return {
    pacer,
    owed: async (root, source, now) =>
      owedPlanHours({ records: await recentRecords(root, source, now), now, offsetMs, planUrl }),
  };
}
