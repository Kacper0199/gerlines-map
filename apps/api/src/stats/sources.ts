import { type DB, landCondition } from "@gerlines/db";
import { addDays, localDate } from "@gerlines/schema/service-day";
import { type Kysely, type RawBuilder, sql, type Transaction } from "kysely";
import { monotonicNow } from "../monotonic.ts";
import {
  LaneHeld,
  type LaneRead,
  ReadLane,
  type SourcesWait,
  withStatementTimeout,
} from "./lane.ts";
import type { SourceUse } from "./source-catalog.ts";

/**
 * The rows of a statistic whose sources are asked: the scope its rollups read, in stop rows of `stat_stop`, or for
 * `legs` the leg rows of `stat_segment` on those stop place pairs, every category, as the segment profile's
 * comparison with all trains reads them. `trains` is several train numbers at once, every operator and category, as
 * the reliability of a journey's legs reads them.
 */
export type ObservationScope =
  | { readonly kind: "network" }
  | { readonly kind: "land"; readonly landCode: string }
  | { readonly kind: "station"; readonly stopPlaceId: string }
  | {
      readonly kind: "train";
      readonly trainNumber: string;
      readonly operatorId?: string | undefined;
    }
  | { readonly kind: "line"; readonly lineName: string; readonly operatorId?: string | undefined }
  | { readonly kind: "legs"; readonly pairs: readonly (readonly [string, string])[] }
  | { readonly kind: "trains"; readonly trainNumbers: readonly string[] };

export interface ObservationRange {
  readonly from: string;
  readonly to: string;
  readonly categories?: readonly string[] | undefined;
}

/**
 * Stop rows of one source and one timetable version in scope: `sourceId` is null for stops no source observed,
 * `feedVersionId` null for trips without a timetable version (added trips, backfilled runs).
 */
export interface ObservedRows {
  readonly sourceId: string | null;
  readonly feedVersionId: number | null;
  readonly firstDay: string;
  readonly lastDay: string;
  readonly stops: number;
}

/** What an answer asks the sources with: how long it still waits. */
export interface SourcesAsk {
  readonly wait: SourcesWait;
}

/** The settled marker the entries are compared with: null while it is not known. */
interface Marked {
  readonly marker: string | null;
  readonly wait: SourcesWait;
}

export interface ObservedAnswer {
  readonly rows: ObservedRows[];
  /** Some rows were held from before the marker changed and are being read again. */
  readonly stale: boolean;
}

/** One day's stop rows of a network or Land scope by category, source and timetable version. */
export interface DayRow {
  readonly day: string;
  readonly categoryCode: string | null;
  readonly sourceId: string | null;
  readonly feedVersionId: number | null;
  readonly stops: number;
}

interface Held<T> {
  readonly marker: string | null;
  readonly at: number;
  readonly value: T;
}

interface Reading<T> {
  readonly read: LaneRead<unknown>;
  readonly done: Promise<T>;
}

export type DayScope = Extract<ObservationScope, { kind: "network" | "land" }>;
export type OneScope = Exclude<ObservationScope, { kind: "network" | "land" | "trains" }>;

/** Reads the day rows of a scope for some days in one statement, cancelled after `timeoutMs`. */
export type DayReader = (
  scope: DayScope,
  days: readonly string[],
  timeoutMs: number,
) => Promise<DayRow[]>;

/** Reads the rows of one scope in one statement, cancelled after `timeoutMs`. */
export type ScopeReader = (
  scope: OneScope,
  range: ObservationRange,
  timeoutMs: number,
) => Promise<ObservedRows[]>;

/** Reads the rows of several train numbers in one statement, each number's apart, cancelled after `timeoutMs`. */
export type TrainsReader = (
  numbers: readonly string[],
  range: ObservationRange,
  timeoutMs: number,
) => Promise<ReadonlyMap<string, ObservedRows[]>>;

/**
 * The Land filter of the figures a scope describes: the network's figures count the 16 Länder only (stops abroad and
 * without a Land stand apart), a Land's its own stops.
 */
export function figuresLand(scope: DayScope): "germany" | string {
  return scope.kind === "network" ? "germany" : scope.landCode;
}

/**
 * The day rows of `stat_stop` with the timetable version of each trip, filtered in the statement by the Land
 * condition of the rollup reads (`landCondition` of the database package), so the block names the rows the figures
 * count.
 */
export function databaseDayReader(db: Kysely<DB>): DayReader {
  return (scope, days, timeoutMs) =>
    withStatementTimeout(db, timeoutMs, async (trx) => {
      const land = landCondition(figuresLand(scope));
      const result = await sql<{
        day: string;
        category_code: string | null;
        source_id: string | null;
        feed_version_id: number | null;
        stops: number;
      }>`
        SELECT s.day::text AS day, s.category_code, s.source_id, ti.feed_version_id, count(*)::int AS stops
          FROM stat_stop s
          JOIN trip_instance ti ON ti.trip_instance_id = s.trip_instance_id
          LEFT JOIN stop_place_land l ON l.stop_place_id = s.stop_place_id
         WHERE s.day = ANY(${[...days]}::date[]) AND ${land ?? sql`true`}
         GROUP BY 1, 2, 3, 4`.execute(trx);
      return result.rows.map((row) => ({
        day: row.day,
        categoryCode: row.category_code,
        sourceId: row.source_id,
        feedVersionId: row.feed_version_id,
        stops: row.stops,
      }));
    });
}

interface ScopedRow {
  train_number?: string;
  source_id: string | null;
  feed_version_id: number | null;
  first_day: string;
  last_day: string;
  stops: number;
}

/**
 * The statement of a scoped read: the stop or leg rows in scope summed per trip and source first, through the
 * scope's index, then each trip's timetable version looked up by the trip's primary key, so no statement reads more
 * of `trip_instance` than the trips in scope. The `LIMIT 1` of the lookup (the key admits one row) keeps the planner
 * from turning it into a join over the whole table, which it chose for 30 train numbers of a month of 1.3 million
 * trips (2.5 s against 30 ms). With `byTrain`, the rows of each train number apart.
 */
export function scopedStatement(
  table: "stat_stop" | "stat_segment",
  conditions: readonly RawBuilder<unknown>[],
  byTrain = false,
): RawBuilder<ScopedRow> {
  const inner = byTrain ? sql`s.train_number, ` : sql``;
  const outer = byTrain ? sql`r.train_number, ` : sql``;
  return sql<ScopedRow>`
    SELECT ${outer}r.source_id, t.feed_version_id, min(r.first_day)::text AS first_day,
           max(r.last_day)::text AS last_day, sum(r.stops)::int AS stops
      FROM (SELECT s.trip_instance_id, ${inner}s.source_id, min(s.day) AS first_day, max(s.day) AS last_day,
                   count(*) AS stops
              FROM ${sql.table(table)} s
             WHERE ${sql.join(conditions, sql` AND `)}
             GROUP BY s.trip_instance_id, ${inner}s.source_id) r
      JOIN LATERAL (SELECT ti.feed_version_id FROM trip_instance ti
                     WHERE ti.trip_instance_id = r.trip_instance_id LIMIT 1) t ON true
     GROUP BY ${outer}r.source_id, t.feed_version_id`;
}

function observedOf(row: ScopedRow): ObservedRows {
  return {
    sourceId: row.source_id,
    feedVersionId: row.feed_version_id,
    firstDay: row.first_day,
    lastDay: row.last_day,
    stops: row.stops,
  };
}

function periodConditions(range: ObservationRange, withCategories: boolean): RawBuilder<unknown>[] {
  return [
    sql`s.day BETWEEN ${range.from}::date AND ${range.to}::date`,
    ...(withCategories && range.categories && range.categories.length > 0
      ? [sql`s.category_code = ANY(${[...range.categories]}::text[])`]
      : []),
  ];
}

/** The scoped statement of one scope with its conditions. */
export function oneScopeStatement(scope: OneScope, range: ObservationRange): RawBuilder<ScopedRow> {
  return scopedStatement(scope.kind === "legs" ? "stat_segment" : "stat_stop", [
    ...periodConditions(range, scope.kind !== "legs"),
    ...scopeConditions(scope),
  ]);
}

/** The scoped statement of several train numbers, every operator and category. */
export function trainsStatement(
  numbers: readonly string[],
  range: ObservationRange,
): RawBuilder<ScopedRow> {
  return scopedStatement(
    "stat_stop",
    [...periodConditions(range, false), sql`s.train_number = ANY(${[...numbers]}::text[])`],
    true,
  );
}

export function databaseScopeReader(db: Kysely<DB>): ScopeReader {
  return (scope, range, timeoutMs) =>
    withStatementTimeout(db, timeoutMs, async (trx) => {
      const result = await oneScopeStatement(scope, range).execute(trx);
      return result.rows.map(observedOf);
    });
}

export function databaseTrainsReader(db: Kysely<DB>): TrainsReader {
  return (numbers, range, timeoutMs) =>
    withStatementTimeout(db, timeoutMs, async (trx) => {
      const result = await trainsStatement(numbers, range).execute(trx);
      const byNumber = new Map<string, ObservedRows[]>();
      for (const row of result.rows) {
        const number = row.train_number ?? "";
        byNumber.set(number, [...(byNumber.get(number) ?? []), observedOf(row)]);
      }
      return byNumber;
    });
}

/**
 * Reads what tells whether service days before `settledBefore` changed, cancelled after `timeoutMs`; null while it is
 * not known, and then held entries count as not stale.
 */
export type MarkerReader = (settledBefore: string, timeoutMs: number) => Promise<string | null>;

/** The jobs that write stop rows of past service days: the backfill loads. */
export const PAST_DAY_JOBS = ["backfill-load", "backfill", "archive-backfill"] as const;

type MarkerPart = (trx: Transaction<DB>, boundary: string) => Promise<string>;

/** The last finished run of a job that writes past days. */
const lastLoad: MarkerPart = async (trx) => {
  const result = await sql<{ loaded: string | null }>`
    SELECT max(finished_at)::text AS loaded FROM ingest_run
     WHERE status = 'succeeded' AND job = ANY(${[...PAST_DAY_JOBS]}::text[])`.execute(trx);
  return result.rows[0]?.loaded ?? "never";
};

/** Every change to days before the boundary still waiting in the two invalidation logs of the level-1 rollups. */
const pendingChanges: MarkerPart = async (trx, boundary) => {
  const result = await sql<{ pending: string }>`
    SELECT md5(coalesce(string_agg(entry, ',' ORDER BY entry), '')) AS pending
      FROM (SELECT 'raw ' || l.hypertable_id || ' ' || l.lowest_modified_value || ' '
                   || l.greatest_modified_value AS entry
              FROM _timescaledb_catalog.continuous_aggs_hypertable_invalidation_log l
              JOIN _timescaledb_catalog.continuous_agg ca ON ca.raw_hypertable_id = l.hypertable_id
             WHERE ca.user_view_name IN ('stat_stop', 'stat_segment')
               AND l.lowest_modified_value < ${boundary}::bigint
            UNION ALL
            SELECT 'rollup ' || l.materialization_id || ' ' || l.lowest_modified_value || ' '
                   || l.greatest_modified_value
              FROM _timescaledb_catalog.continuous_aggs_materialization_invalidation_log l
              JOIN _timescaledb_catalog.continuous_agg ca ON ca.mat_hypertable_id = l.materialization_id
             WHERE ca.user_view_name IN ('stat_stop', 'stat_segment')
               AND l.lowest_modified_value < ${boundary}::bigint) pending`.execute(trx);
  return result.rows[0]?.pending ?? "";
};

/**
 * What can change settled days of `stat_stop` and `stat_segment`: the last finished run of a job that writes past
 * days (`PAST_DAY_JOBS`), and every change to those days still waiting in the rollups' invalidation logs, which a
 * refresh of those days, forced or by its policy, removes once it has written them. The half-hourly policy runs leave
 * it as it is unless they write past days. The two parts are read in statements of their own: a part that fails
 * (a role without the grant, a timeout) keeps its last known value, or is unknown before it was ever read, so one
 * missing grant does not cost the other part. Null while neither part was ever read.
 */
export function databaseSettledMarker(db: Kysely<DB>): MarkerReader {
  const known: (string | null)[] = [null, null];
  return async (settledBefore, timeoutMs) => {
    const boundary = String(BigInt(Date.parse(`${settledBefore}T00:00:00Z`)) * 1000n);
    const until = monotonicNow() + timeoutMs;
    for (const [index, part] of [lastLoad, pendingChanges].entries()) {
      const left = until - monotonicNow();
      if (left < 1) break;
      const value = await withStatementTimeout(db, left, (trx) => part(trx, boundary)).catch(
        () => null,
      );
      if (value !== null) known[index] = value;
    }
    const [loaded, pending] = known;
    return loaded === null && pending === null
      ? null
      : `loaded ${loaded ?? "unknown"} pending ${pending ?? "unknown"}`;
  };
}

export interface ObservationSourcesOptions {
  readonly now?: () => number;
  readonly elapsed?: () => number;
  readonly chunkDays?: number;
  readonly lane?: ReadLane;
  readonly readDays?: DayReader;
  readonly readScope?: ScopeReader;
  readonly readTrains?: TrainsReader;
  readonly readMarker?: MarkerReader;
}

export interface FeedVersionRow {
  readonly id: number;
  readonly sourceId: string;
  readonly version: string;
}

/** Every timetable version of `feed_version`, cancelled after `timeoutMs`. */
export function readFeedVersions(db: Kysely<DB>, timeoutMs: number): Promise<FeedVersionRow[]> {
  return withStatementTimeout(db, timeoutMs, async (trx) => {
    const result = await sql<FeedVersionRow>`
      SELECT feed_version_id AS id, source_id AS "sourceId",
             coalesce(feed_version, published_on::text) AS version
        FROM feed_version`.execute(trx);
    return result.rows;
  });
}

/** Days this far back can still change with every refresh (the statistics routes' settling window). */
const SETTLING_DAYS = 2;
const RECENT_TTL_MS = 60_000;
/**
 * Most days one statement reads: under a second at half a million stop rows a day, inside the block's 2 s deadline,
 * which is also the statement's timeout.
 */
export const SOURCE_CHUNK_DAYS = 2;
/** Days held over all scopes (the network and each Land). */
export const SOURCE_DAYS_HELD = 4_000;
/** Scoped answers held: a station, train, line or legs over one period, or one train number of a reliability read. */
export const SOURCE_SCOPES_HELD = 2_000;
/** How long the settled marker is held before it is read again. */
export const SETTLED_MARKER_TTL_MS = 30_000;
/** A settled day or period is read again after this long whatever the marker, served as held meanwhile. */
export const SETTLED_HELD_MS = 86_400_000;

/** `stale`: held from before the marker changed; `aged`: held longer than `SETTLED_HELD_MS`. */
type State = "fresh" | "stale" | "aged" | "missing";

/**
 * The sources of the stop rows a statistic counts, every statement through one lane (`ReadLane`): at most one at once
 * in the process, each started only while an answer still waits for it and cancelled at that answer's deadline.
 * Scoped reads (a station, a train number, a line, legs, several train numbers) go through the scope's index, sum
 * per trip and look each trip's timetable version up by its key; their answers are held per scope and period. The
 * network and a Land read every stop row of the period, so their rows are summed per service day by category,
 * source and timetable version, the Land filtered in the statement, read in statements of at most two days and held
 * per day as each lands, so an answer that does not wait for them all leaves the next one warmer. A day or period
 * that can still change is held for a minute. A settled one is held until the settled marker changes
 * (`databaseSettledMarker`: a backfill load, or a change to past days pending in or removed from the rollups'
 * invalidation logs), not with the rollup policies' half-hourly runs, and then served as held, `stale`, while it is
 * read again; after a day it is read again in any case, served as held meanwhile but not stale. While the marker is
 * not known (it failed, timed out or was not waited for), held entries count as not stale and the marker is read
 * again later. No level-2 rollup has a source column, which would make this a read like any rollup.
 */
export class ObservationSources {
  private readonly now: () => number;
  private readonly elapsed: () => number;
  private readonly chunkDays: number;
  private readonly lane: ReadLane;
  private readonly readDayRows: DayReader;
  private readonly readScopeRows: ScopeReader;
  private readonly readTrainRows: TrainsReader;
  private readonly markers: LaneHeld<string | null>;
  private readonly days = new Map<string, Held<readonly DayRow[]>>();
  private readonly dayReads = new Map<string, Reading<void>>();
  private readonly scopes = new Map<string, Held<readonly ObservedRows[]>>();
  private readonly scopeReads = new Map<string, Reading<readonly ObservedRows[]>>();

  constructor(
    db: Kysely<DB>,
    {
      now = Date.now,
      elapsed = monotonicNow,
      chunkDays = SOURCE_CHUNK_DAYS,
      lane = new ReadLane(),
      readDays = databaseDayReader(db),
      readScope = databaseScopeReader(db),
      readTrains = databaseTrainsReader(db),
      readMarker = databaseSettledMarker(db),
    }: ObservationSourcesOptions = {},
  ) {
    this.now = now;
    this.elapsed = elapsed;
    this.chunkDays = chunkDays;
    this.lane = lane;
    this.readDayRows = readDays;
    this.readScopeRows = readScope;
    this.readTrainRows = readTrains;
    this.markers = new LaneHeld(
      lane,
      (timeoutMs, settledBefore) => readMarker(settledBefore, timeoutMs),
      SETTLED_MARKER_TTL_MS,
      elapsed,
    );
  }

  /** The rows of `scope` in `range`, read under the settled marker and only while the answer waits. */
  async rows(
    scope: ObservationScope,
    range: ObservationRange,
    ask: SourcesAsk,
  ): Promise<ObservedAnswer> {
    const marker = await this.markers
      .get(ask.wait, this.settledBefore(this.now()))
      .catch(() => null);
    const asked: Marked = { marker, wait: ask.wait };
    switch (scope.kind) {
      case "network":
      case "land":
        return this.fromDays(scope, range, asked);
      case "trains":
        return this.ofTrains(scope.trainNumbers, range, asked);
      default:
        return this.ofScope(scope, range, asked);
    }
  }

  /** Days of one scope held at the moment, for tests and measurements. */
  heldDays(scope: DayScope): number {
    const prefix = `${dayScopeKey(scope)}|`;
    return [...this.days.keys()].filter((key) => key.startsWith(prefix)).length;
  }

  /** Scoped answers held at the moment, for tests and measurements. */
  heldScopes(): number {
    return this.scopes.size;
  }

  private settledBefore(at: number): string {
    return addDays(localDate(at), -SETTLING_DAYS);
  }

  private stateOf(
    found: Held<unknown> | undefined,
    settled: boolean,
    marker: string | null,
    at: number,
  ): State {
    if (!found) return "missing";
    if (!settled) return at - found.at < RECENT_TTL_MS ? "fresh" : "missing";
    if (marker !== null && found.marker !== marker) return "stale";
    return at - found.at < SETTLED_HELD_MS ? "fresh" : "aged";
  }

  private async fromDays(
    scope: DayScope,
    range: ObservationRange,
    { marker, wait }: Marked,
  ): Promise<ObservedAnswer> {
    const at = this.elapsed();
    const settledBefore = this.settledBefore(this.now());
    const prefix = dayScopeKey(scope);
    const wanted: string[] = [];
    for (let day = range.from; day <= range.to; day = addDays(day, 1)) wanted.push(day);
    const states = wanted.map((day) =>
      this.stateOf(this.days.get(`${prefix}|${day}`), day < settledBefore, marker, at),
    );
    const due: string[] = [];
    wanted.forEach((day, index) => {
      if (states[index] === "fresh") return;
      const running = this.dayReads.get(`${prefix}|${day}`);
      if (running) running.read.join(wait);
      else due.push(day);
    });
    for (let start = 0; start < due.length; start += this.chunkDays) {
      this.readDays(scope, due.slice(start, start + this.chunkDays), marker, wait);
    }
    await Promise.all(
      wanted
        .filter((_, index) => states[index] === "missing")
        .map((day) => this.dayReads.get(`${prefix}|${day}`)?.done),
    );
    return {
      rows: summedRows(
        wanted.flatMap((day) => this.days.get(`${prefix}|${day}`)?.value ?? []),
        range.categories,
      ),
      stale: states.includes("stale"),
    };
  }

  private readDays(
    scope: DayScope,
    chunk: readonly string[],
    marker: string | null,
    wait: SourcesWait,
  ): void {
    const prefix = dayScopeKey(scope);
    const read = this.lane.read((timeoutMs) => this.readDayRows(scope, chunk, timeoutMs), wait);
    const done = read.result
      .then((rows) => {
        const at = this.elapsed();
        for (const day of chunk) {
          const key = `${prefix}|${day}`;
          this.days.delete(key);
          this.days.set(key, { marker, at, value: rows.filter((row) => row.day === day) });
        }
        bound(this.days, SOURCE_DAYS_HELD);
      })
      .finally(() => {
        for (const day of chunk) {
          const key = `${prefix}|${day}`;
          if (this.dayReads.get(key)?.read === read) this.dayReads.delete(key);
        }
      });
    done.catch(() => undefined);
    for (const day of chunk) this.dayReads.set(`${prefix}|${day}`, { read, done });
  }

  private ofScope(scope: OneScope, range: ObservationRange, ask: Marked): Promise<ObservedAnswer> {
    if (scope.kind === "legs" && scope.pairs.length === 0) {
      return Promise.resolve({ rows: [], stale: false });
    }
    const key = oneScopeKey(scope, range);
    return this.scoped([key], range, ask, async (_due, timeoutMs) => {
      return new Map([[key, await this.readScopeRows(scope, range, timeoutMs)]]);
    });
  }

  private ofTrains(
    numbers: readonly string[],
    range: ObservationRange,
    ask: Marked,
  ): Promise<ObservedAnswer> {
    const plain = { from: range.from, to: range.to };
    const unique = [...new Set(numbers)].sort();
    const keys = new Map(
      unique.map((number) => [oneScopeKey({ kind: "train", trainNumber: number }, plain), number]),
    );
    return this.scoped([...keys.keys()], plain, ask, async (due, timeoutMs) => {
      const found = await this.readTrainRows(
        due.map((key) => keys.get(key) ?? ""),
        plain,
        timeoutMs,
      );
      return new Map(due.map((key) => [key, found.get(keys.get(key) ?? "") ?? []]));
    });
  }

  /**
   * The held rows of each key, reading those neither fresh nor already being read in one statement through the lane,
   * and joining the reads already running for the others.
   */
  private async scoped(
    keys: readonly string[],
    range: ObservationRange,
    { marker, wait }: Marked,
    readDue: (
      due: readonly string[],
      timeoutMs: number,
    ) => Promise<ReadonlyMap<string, readonly ObservedRows[]>>,
  ): Promise<ObservedAnswer> {
    const at = this.elapsed();
    const settled = range.to < this.settledBefore(this.now());
    const states = keys.map((key) => this.stateOf(this.scopes.get(key), settled, marker, at));
    const due: string[] = [];
    keys.forEach((key, index) => {
      if (states[index] === "fresh") return;
      const running = this.scopeReads.get(key);
      if (running) running.read.join(wait);
      else due.push(key);
    });
    if (due.length > 0) this.readScopes(due, marker, wait, readDue);
    const parts = await Promise.all(
      keys.map((key, index) =>
        states[index] === "missing"
          ? (this.scopeReads.get(key)?.done ?? Promise.resolve([]))
          : Promise.resolve(this.scopes.get(key)?.value ?? []),
      ),
    );
    return { rows: parts.flat(), stale: states.includes("stale") };
  }

  private readScopes(
    due: readonly string[],
    marker: string | null,
    wait: SourcesWait,
    readDue: (
      due: readonly string[],
      timeoutMs: number,
    ) => Promise<ReadonlyMap<string, readonly ObservedRows[]>>,
  ): void {
    const read = this.lane.read((timeoutMs) => readDue(due, timeoutMs), wait);
    const done = read.result
      .then((found) => {
        const at = this.elapsed();
        for (const key of due) {
          this.scopes.delete(key);
          this.scopes.set(key, { marker, at, value: found.get(key) ?? [] });
        }
        bound(this.scopes, SOURCE_SCOPES_HELD);
        return found;
      })
      .finally(() => {
        for (const key of due)
          if (this.scopeReads.get(key)?.read === read) this.scopeReads.delete(key);
      });
    done.catch(() => undefined);
    for (const key of due) {
      const mine = done.then((found) => found.get(key) ?? []);
      mine.catch(() => undefined);
      this.scopeReads.set(key, { read, done: mine });
    }
  }
}

function bound(map: Map<string, unknown>, most: number): void {
  while (map.size > most) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) return;
    map.delete(oldest);
  }
}

/** Day rows in day order summed per source and timetable version, within the asked categories. */
function summedRows(
  rows: readonly DayRow[],
  categories: readonly string[] | undefined,
): ObservedRows[] {
  const asked = categories ? new Set(categories) : null;
  const summed = new Map<string, ObservedRows>();
  for (const row of rows) {
    if (asked && !(row.categoryCode !== null && asked.has(row.categoryCode))) continue;
    const key = `${row.sourceId ?? ""}\u0000${row.feedVersionId ?? ""}`;
    const sum = summed.get(key);
    summed.set(key, {
      sourceId: row.sourceId,
      feedVersionId: row.feedVersionId,
      firstDay: sum?.firstDay ?? row.day,
      lastDay: row.day,
      stops: (sum?.stops ?? 0) + row.stops,
    });
  }
  return [...summed.values()];
}

function dayScopeKey(scope: DayScope): string {
  return scope.kind === "network" ? "network" : `land:${scope.landCode}`;
}

function oneScopeKey(scope: OneScope, range: ObservationRange): string {
  const period = [range.from, range.to, [...(range.categories ?? [])].sort().join(",")];
  switch (scope.kind) {
    case "station":
      return ["station", scope.stopPlaceId, ...period].join("|");
    case "train":
      return ["train", scope.trainNumber, scope.operatorId ?? "", ...period].join("|");
    case "line":
      return ["line", scope.lineName, scope.operatorId ?? "", ...period].join("|");
    case "legs":
      return [
        "legs",
        scope.pairs.map(([from, to]) => `${from}>${to}`).join(","),
        range.from,
        range.to,
      ].join("|");
  }
}

function scopeConditions(scope: OneScope): RawBuilder<unknown>[] {
  switch (scope.kind) {
    case "station":
      return [sql`s.stop_place_id = ${scope.stopPlaceId}::uuid`];
    case "train":
      return [
        sql`s.train_number = ${scope.trainNumber}`,
        ...(scope.operatorId ? [sql`s.operator_id = ${scope.operatorId}`] : []),
      ];
    case "line":
      return [
        sql`s.line_name = ${scope.lineName}`,
        ...(scope.operatorId ? [sql`s.operator_id = ${scope.operatorId}`] : []),
      ];
    case "legs":
      return [
        sql`(s.from_stop_place_id, s.to_stop_place_id) IN (${sql.join(
          scope.pairs.map(([from, to]) => sql`(${from}::uuid, ${to}::uuid)`),
        )})`,
      ];
  }
}

/**
 * The uses of a statistic's rows: each source that observed stops (role `observations`) and each timetable version
 * their trips ran on (role `timetable`), with the first and last service day of each. Stops no source observed name
 * no source; a version the table does not list is left out.
 */
export function observationUses(
  rows: readonly ObservedRows[],
  versions: ReadonlyMap<number, FeedVersionRow>,
): SourceUse[] {
  const uses: SourceUse[] = [];
  for (const row of rows) {
    if (row.sourceId !== null) {
      uses.push({ id: row.sourceId, role: "observations", from: row.firstDay, to: row.lastDay });
    }
    const version = row.feedVersionId === null ? undefined : versions.get(row.feedVersionId);
    if (version) {
      uses.push({
        id: version.sourceId,
        role: "timetable",
        version: version.version,
        from: row.firstDay,
        to: row.lastDay,
      });
    }
  }
  return uses;
}
