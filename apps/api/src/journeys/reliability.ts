import { TrainCategory } from "@gerlines/schema";
import {
  JOURNEY_RELIABILITY_DAYS,
  JOURNEY_RELIABILITY_OPERATOR_MAX,
  JOURNEY_RELIABILITY_TRAINS_MAX,
  type JourneyReliabilityResponse,
  type TrainReliability,
} from "@gerlines/schema/journeys";
import { addDays, localDate } from "@gerlines/schema/service-day";
import type { StatsRunGroup, StatsTrain } from "@gerlines/schema/stats";
import { z } from "zod";
import { RELIABILITY_CACHE_ENTRIES, RELIABILITY_CACHE_MS } from "../limits.ts";
import { monotonicNow } from "../monotonic.ts";
import { StatsCache } from "../stats/cache.ts";
import { STATS_STATEMENT_TIMEOUT_MS } from "../stats/config.ts";
import { QueuedReads } from "../stats/queued-reads.ts";
import { cutRange } from "../stats/range.ts";
import {
  gated,
  type ReadGate,
  readGate,
  STATS_READ_QUERIES,
  StatsBusyError,
} from "../stats/reads.ts";
import type { AnswerOptions, SourcesOutcome, SourcesPolicy, StatsRange } from "../stats/service.ts";
import { foldName } from "./filters.ts";

export { RELIABILITY_CACHE_ENTRIES, RELIABILITY_CACHE_MS } from "../limits.ts";

const READS_IN_FLIGHT = 1;
const TRAIN_NUMBER = /^[0-9A-Za-z]{1,12}$/;
const OPERATOR_NAME = /^[\p{L}\p{N}][\p{L}\p{N} .,&()'+-]*$/u;
const LEGAL_FORMS = new Set([
  "ag",
  "gmbh",
  "mbh",
  "co",
  "kg",
  "se",
  "ug",
  "ohg",
  "kgaa",
  "sa",
  "bv",
]);

export { type ReadGate, readGate, StatsBusyError } from "../stats/reads.ts";

export interface ReliabilityKey {
  readonly category: TrainCategory;
  readonly number: string;
  readonly operator: string | null;
}

/**
 * What the statistics service answers for a train number (`StatsService.train`, read here without its sources
 * block), and the sources block of several train numbers in one read (`StatsService.trainsSources`).
 */
export interface ReliabilitySource {
  train(
    number: string,
    operatorId: string | null,
    range: StatsRange,
    options?: AnswerOptions,
  ): Promise<StatsTrain>;
  trainsSources?(
    numbers: readonly string[],
    range: { from: string; to: string },
    figures: Promise<unknown>,
    policy?: SourcesPolicy,
  ): Promise<SourcesOutcome>;
}

export function reliabilityCache(now: () => number = monotonicNow): StatsCache {
  return new StatsCache({ maxEntries: RELIABILITY_CACHE_ENTRIES, now });
}

export interface ReliabilityContext {
  readonly source: ReliabilitySource;
  readonly now: () => number;
  readonly cache?: StatsCache;
  readonly reads?: ReadGate;
  /** How the answer waits for its sources block. */
  readonly policy?: SourcesPolicy;
}

/** How long a reliability answer waits in all, and the request's signal; without them it waits for every read. */
export interface RouteWait {
  readonly deadlineMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

/**
 * How long `GET /journeys/reliability` waits for its trains in all, then answers 503: as long as the statistics let one
 * statement run, so a train whose statement still runs is cached for the client's next try.
 */
export const RELIABILITY_ROUTE_DEADLINE_MS = STATS_STATEMENT_TIMEOUT_MS;

/** The last 30 Berlin service days, today included, up to the whole hour of the instant. */
export function reliabilityRange(nowMs: number): StatsRange {
  const to = localDate(nowMs);
  return cutRange({ from: addDays(to, 1 - JOURNEY_RELIABILITY_DAYS), to }, nowMs);
}

export type ParsedReliabilityQuery =
  | { readonly ok: true; readonly trains: ReliabilityKey[] }
  | { readonly ok: false; readonly message: string };

/** `train=<category>~<number>[~<operator>]`, repeated, at most 30. */
export function parseReliabilityQuery(values: readonly string[]): ParsedReliabilityQuery {
  if (values.length === 0) return { ok: false, message: "name at least one train" };
  if (values.length > JOURNEY_RELIABILITY_TRAINS_MAX) {
    return { ok: false, message: `at most ${JOURNEY_RELIABILITY_TRAINS_MAX} trains` };
  }
  const trains: ReliabilityKey[] = [];
  for (const value of values) {
    const [categoryText, number, ...rest] = value.split("~");
    const category = TrainCategory.safeParse(categoryText);
    const operator = rest.length === 0 ? null : rest.join("~").trim();
    const operatorValid =
      operator === null ||
      (operator.length > 0 &&
        operator.length <= JOURNEY_RELIABILITY_OPERATOR_MAX &&
        OPERATOR_NAME.test(operator));
    if (!(category.success && number && TRAIN_NUMBER.test(number) && operatorValid)) {
      return { ok: false, message: "each train is category~number with an optional ~operator" };
    }
    trains.push({ category: category.data, number, operator });
  }
  return { ok: true, trains };
}

const AsOf = z.iso.datetime({ offset: true });

export type ParsedReliabilityRequest =
  | { readonly ok: true; readonly trains: ReliabilityKey[]; readonly asOf: number }
  | { readonly ok: false; readonly path: "train" | "at"; readonly message: string };

/**
 * The asked trains and the instant the 30 days end with: `at` as the map shows it, so a recorded day is rated by what
 * was known then, never past now; now without it.
 */
export function parseReliabilityRequest(
  trains: readonly string[],
  at: string | undefined,
  nowMs: number,
): ParsedReliabilityRequest {
  const parsed = parseReliabilityQuery(trains);
  if (!parsed.ok) return { ...parsed, path: "train" };
  if (at === undefined) return { ...parsed, asOf: nowMs };
  const instant = AsOf.safeParse(at.replace(/ (?=\d\d:?\d\d$)/, "+"));
  return instant.success
    ? { ...parsed, asOf: Math.min(Date.parse(instant.data), nowMs) }
    : { ok: false, path: "at", message: "must be an ISO instant with an offset" };
}

/** DELFI pads trip numbers with zeros (001028); the rollups hold them as written by the sources (1028). */
export function lookupNumber(number: string): string {
  return number.replace(/^0+(?=\d)/, "");
}

function tokensOf(name: string): string[] {
  return foldName(name)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token !== "" && !LEGAL_FORMS.has(token));
}

function leadingMatch(left: readonly string[], right: readonly string[]): number {
  let count = 0;
  while (count < left.length && count < right.length && left[count] === right[count]) count += 1;
  return count;
}

function operatorKey(group: StatsRunGroup): string {
  return group.operator?.id ?? "";
}

/** The groups of one operator: the only one, or the one whose name the leg's operator starts like. */
function groupsOfOperator(
  groups: readonly StatsRunGroup[],
  operator: string | null,
): StatsRunGroup[] | null {
  const operators = [...new Set(groups.map(operatorKey))];
  if (operators.length <= 1) return [...groups];
  if (operator === null) return null;
  const wanted = tokensOf(operator);
  const scored = operators.map((id) => {
    const name = groups.find((group) => operatorKey(group) === id)?.operator?.name ?? id;
    return { id, score: leadingMatch(wanted, tokensOf(name)) };
  });
  const best = Math.max(...scored.map((entry) => entry.score));
  const winners = scored.filter((entry) => entry.score === best);
  if (best === 0 || winners.length !== 1) return null;
  return groups.filter((group) => operatorKey(group) === winners[0]?.id);
}

function firstObservedDay(groups: readonly StatsRunGroup[]): string | null {
  let first: string | null = null;
  for (const group of groups) {
    for (const day of group.byDay) {
      if (day.observedArrivals > 0 && (first === null || day.day < first)) first = day.day;
    }
  }
  return first;
}

function resolve(key: ReliabilityKey, train: StatsTrain | undefined): TrainReliability {
  const base = { category: key.category, number: key.number, operator: key.operator };
  const inCategory = (train?.groups ?? []).filter(
    (group) => group.category === key.category && group.summary.observedArrivals > 0,
  );
  if (inCategory.length === 0) return { status: "missing", ...base, reason: "no_observations" };
  const chosen = groupsOfOperator(inCategory, key.operator);
  if (chosen === null) return { status: "missing", ...base, reason: "ambiguous" };
  const rated = chosen.filter((group) => group.summary.punctual6 !== null);
  let observed = 0;
  let punctual = 0;
  let runs = 0;
  for (const group of rated) {
    const arrivals = group.summary.observedArrivals;
    observed += arrivals;
    punctual += Math.round((group.summary.punctual6 ?? 0) * arrivals);
    runs += group.runs;
  }
  if (observed === 0) return { status: "missing", ...base, reason: "no_observations" };
  return {
    status: "known",
    ...base,
    punctual6: punctual / observed,
    observedArrivals: observed,
    runs,
    firstDay: firstObservedDay(rated),
  };
}

async function inBatches<T, R>(
  items: readonly T[],
  size: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += size) {
    results.push(...(await Promise.all(items.slice(start, start + size).map(run))));
  }
  return results;
}

function cacheKeyOf(number: string, { from, to, before }: StatsRange): string {
  return `train|${number}|${from}|${to}|${before?.day}T${before?.hour}`;
}

/** How many statistics reads the keys need: distinct numbers, padded ones as one, cached ones free. */
export function uncachedTrains(
  keys: readonly ReliabilityKey[],
  cache: StatsCache,
  nowMs: number,
): number {
  const range = reliabilityRange(nowMs);
  const numbers = new Set(keys.map((key) => lookupNumber(key.number)));
  return [...numbers].filter((number) => !cache.holds(cacheKeyOf(number, range))).length;
}

const queuedOf = new WeakMap<StatsCache, QueuedReads>();

/**
 * The read of one train number through the cache. A read that waits in the line of the statistics reads is shared by
 * every answer that asks for the number meanwhile and leaves the line only when all of them have stopped waiting.
 */
function readTrain(
  { source, cache, reads }: Required<Pick<ReliabilityContext, "source" | "cache" | "reads">>,
  number: string,
  range: StatsRange,
  waiting?: AbortSignal,
): Promise<StatsTrain> {
  const key = cacheKeyOf(number, range);
  let queued = queuedOf.get(cache);
  if (!queued) {
    queued = new QueuedReads();
    queuedOf.set(cache, queued);
  }
  const line = queued;
  const read = cache.read(key, RELIABILITY_CACHE_MS, () => {
    const signal = line.open(key);
    return gated(
      reads,
      () => {
        line.started(key, signal);
        return source.train(number, null, range, { policy: "none" });
      },
      STATS_READ_QUERIES.train,
      { signal },
    ).finally(() => line.started(key, signal));
  });
  line.join(key, waiting);
  return read;
}

/**
 * A signal that aborts `deadlineMs` from now, when `caller` aborts, or when `end` is called: the moment an answer
 * stops waiting, so its reads still in the line of the statistics reads leave it and never start.
 */
function waitWhile(
  deadlineMs: number | undefined,
  caller: AbortSignal | undefined,
): { readonly signal: AbortSignal; readonly end: () => void } {
  const stop = new AbortController();
  const abort = () => stop.abort();
  const timer = deadlineMs === undefined ? undefined : setTimeout(abort, deadlineMs);
  if (caller?.aborted) abort();
  else caller?.addEventListener("abort", abort, { once: true });
  return {
    signal: stop.signal,
    end: () => {
      clearTimeout(timer);
      caller?.removeEventListener("abort", abort);
      abort();
    },
  };
}

/** The reliability route stopped waiting: its deadline passed or the client went away. */
export class ReliabilityLateError extends Error {
  override readonly name = "ReliabilityLateError";
  constructor() {
    super("the punctuality was not read in time");
  }
}

/** `pending`, or ReliabilityLateError once `signal` aborts first. */
function beforeAbort<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const late = () => reject(new ReliabilityLateError());
    if (signal.aborted) return late();
    signal.addEventListener("abort", late, { once: true });
    pending.then(
      (value) => {
        signal.removeEventListener("abort", late);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", late);
        reject(error);
      },
    );
  });
}

/**
 * Punctuality of each leg's train number over the last 30 days, read from the statistics rollups
 * (WP-7.2): the groups of the leg's category, narrowed to the leg's operator when several operators
 * run that number. Missing data stays missing with its reason. Each number is read once and kept
 * ten minutes in a bounded cache that requests share, also while the read runs. A request reads
 * one number at a time, so it holds at most the three queries of one train read of the six the
 * process allows; reads past the process-wide gate fail with `StatsBusyError`. The sources block of
 * all the numbers is one read beside them, waited for as `policy` says. Past `deadlineMs`, or once
 * the request's signal aborts, it fails with `ReliabilityLateError`: no further read starts, reads
 * waiting in line leave it, and a read already running fills the cache when its statement ends.
 */
export async function trainReliability(
  keys: readonly ReliabilityKey[],
  {
    source,
    now,
    cache = reliabilityCache(),
    reads = readGate(),
    policy = "grace",
    deadlineMs,
    signal,
  }: ReliabilityContext & RouteWait,
): Promise<JourneyReliabilityResponse> {
  const range = reliabilityRange(now());
  const numbers = [...new Set(keys.map((key) => lookupNumber(key.number)))];
  const waiting = waitWhile(deadlineMs, signal);
  let answers: StatsTrain[];
  let outcome: SourcesOutcome;
  try {
    const figures = inBatches(numbers, READS_IN_FLIGHT, (number) =>
      readTrain({ source, cache, reads }, number, range, waiting.signal),
    );
    const block: Promise<SourcesOutcome> = source.trainsSources
      ? source.trainsSources(numbers, range, figures, policy)
      : Promise.resolve({ stale: false });
    [answers, outcome] = await beforeAbort(Promise.all([figures, block]), waiting.signal);
  } finally {
    waiting.end();
  }
  const byNumber = new Map(numbers.map((number, index) => [number, answers[index]]));
  const refreshed = answers.map((train) => train.freshness.refreshedAt).filter(Boolean);
  return {
    period: { from: range.from, to: range.to, days: JOURNEY_RELIABILITY_DAYS },
    refreshedAt: (refreshed.sort().at(-1) as string | undefined) ?? null,
    trains: keys.map((key) => resolve(key, byNumber.get(lookupNumber(key.number)))),
    ...(outcome.sources ? { sources: outcome.sources } : {}),
  };
}

/** How long `sort=mostReliable` waits for punctuality in all before it answers without the rest. */
export const RELIABILITY_SORT_DEADLINE_MS = 2_000;

const NOT_SETTLED = Symbol("not settled");

/** The value of a read, or NOT_SETTLED once the time is up or the caller has gone away. */
function settleWithin<T>(
  pending: Promise<T>,
  remainingMs: number,
  signal: AbortSignal | undefined,
): Promise<T | typeof NOT_SETTLED> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      stop();
      resolve(NOT_SETTLED);
    };
    const timer = setTimeout(onAbort, remainingMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    pending.then(
      (value) => {
        stop();
        resolve(value);
      },
      (error: unknown) => {
        stop();
        reject(error);
      },
    );
  });
}

export interface DeadlineOptions {
  readonly deadlineMs: number;
  /** The request's signal: once the client has gone away, no further train is read. */
  readonly signal?: AbortSignal | undefined;
  readonly clock?: () => number;
}

/**
 * Punctuality of the keys read within `deadlineMs`, for ranking: the trains are read one at a
 * time as in `trainReliability`, sharing its cache, gate and statements, and only the keys whose
 * train was read are answered. Past the deadline, or once the request's signal aborts, no read
 * starts and the answer does not wait for one still running; trains the cache already holds are
 * still answered. A read still waiting in the line of the statistics reads then leaves it and never
 * starts. A read already running holds its gate slots until the database answers (the statistics
 * service cannot cancel a statement; its 10 s statement timeout bounds it) and fills the cache for
 * the next request. A failing read ends the reading: it is thrown when nothing was read, else the
 * trains read so far are answered.
 */
export async function trainReliabilityWithin(
  keys: readonly ReliabilityKey[],
  {
    source,
    now,
    cache = reliabilityCache(),
    reads = readGate(),
    deadlineMs,
    signal,
    clock = performance.now.bind(performance),
  }: ReliabilityContext & DeadlineOptions,
): Promise<TrainReliability[]> {
  const until = clock() + deadlineMs;
  const range = reliabilityRange(now());
  const numbers = [...new Set(keys.map((key) => lookupNumber(key.number)))];
  const byNumber = new Map<string, StatsTrain>();
  const waiting = waitWhile(deadlineMs, signal);
  let late = false;
  /** One train: its read, or NOT_SETTLED; null when it is past the deadline and not cached. */
  const readOne = (number: string) => {
    const cacheKey = cacheKeyOf(number, range);
    const remaining = late ? 0 : Math.max(0, until - clock());
    if (remaining === 0 && !cache.holds(cacheKey)) return null;
    const read = readTrain({ source, cache, reads }, number, range, waiting.signal);
    return settleWithin(read, remaining, signal);
  };
  try {
    for (const number of numbers) {
      if (signal?.aborted) break;
      let settled: StatsTrain | typeof NOT_SETTLED | null;
      try {
        settled = await readOne(number);
      } catch (error) {
        const leftTheLine = error instanceof StatsBusyError && waiting.signal.aborted;
        if (byNumber.size === 0 && !leftTheLine) throw error;
        break;
      }
      if (settled === NOT_SETTLED) late = true;
      else if (settled !== null) byNumber.set(number, settled);
    }
  } finally {
    waiting.end();
  }
  return keys.flatMap((key) => {
    const train = byNumber.get(lookupNumber(key.number));
    return train === undefined ? [] : [resolve(key, train)];
  });
}
