import {
  type DB,
  type RollupBefore,
  type RollupFilter,
  type RollupGroupColumn,
  type RollupReadOptions,
  type RollupRow,
  type RollupSource,
  readLandNames,
  readOperatorNames,
  readRollupRefreshedAt,
  readRollupSets,
  readStation,
  readStationNames,
  readTrainSegments,
  type SegmentFilter,
  type StationIdentity,
  type TrainSegments,
} from "@gerlines/db";
import { TRAIN_CATEGORIES, type TrainCategory } from "@gerlines/schema";
import { addDays, localDate } from "@gerlines/schema/service-day";
import type { AnswerSource } from "@gerlines/schema/sources";
import {
  STATS_LAG_NOTE,
  STATS_LAND_CODES,
  STATS_MAX_LAG_MINUTES,
  STATS_MAX_SEGMENTS,
  STATS_SEGMENT_MIN_RUNS,
  STATS_SEGMENT_NOTE,
  STATS_STATIONS_MAX,
  type StatsFreshness,
  type StatsLand,
  type StatsLandCode,
  type StatsLine,
  type StatsNetwork,
  type StatsOperator,
  type StatsRhythm,
  type StatsRunGroup,
  type StatsStation,
  type StatsStations,
  type StatsTrain,
  type StatsTrainSegments,
} from "@gerlines/schema/stats";
import type { Kysely } from "kysely";
import { monotonicNow } from "../monotonic.ts";
import { throttledLog } from "../throttled-log.ts";
import { markStale, SourcesLateError } from "./cache.ts";
import { LaneHeld, ReadLane, type SourcesWait, withStatementTimeout } from "./lane.ts";
import { finishedDays } from "./range.ts";
import { GAIN_BINS, segmentOf } from "./segments.ts";
import {
  databaseSourceRows,
  SOURCE_CATALOG_TTL_MS,
  type SourceRow,
  sourcesBlock,
} from "./source-catalog.ts";
import {
  type FeedVersionRow,
  type ObservationRange,
  type ObservationScope,
  ObservationSources,
  observationUses,
  readFeedVersions,
  type SourcesAsk,
} from "./sources.ts";
import {
  daySummary,
  delayHistogram,
  EMPTY_TOTALS,
  hourSummary,
  partialDays,
  ratio,
  summarize,
} from "./summary.ts";

export type Groupings = readonly (readonly RollupGroupColumn[])[];

/** How long a sources block may follow the figures, and how long it may take in all, before an answer goes without it. */
export const SOURCES_GRACE_MS = 250;
export const SOURCES_DEADLINE_MS = 2_000;

/**
 * How an answer waits for its sources block: `grace` up to `graceMs` after its figures and `deadlineMs` in all, then
 * without the block; `deadline` the whole `deadlineMs` however soon the figures are ready, and the answer fails with
 * `SourcesLateError` rather than go without a block that was late or failed; `none` not at all (no block is read).
 * A reader that cannot tell its sources answers without the block under every policy.
 */
export type SourcesPolicy = "grace" | "deadline" | "none";

/** The block a reader names, and whether some of it was held from before the marker changed. */
export interface ReadSources {
  readonly sources: AnswerSource[];
  readonly stale: boolean;
}

/** What an answer got of its block: the block, or nothing when none was read in time. */
export interface SourcesOutcome {
  readonly sources?: AnswerSource[];
  readonly stale: boolean;
}

/** Runs the figure queries of one answer: the statistics routes take their read gate's slots for them. */
export type FiguresGate = <T>(work: () => Promise<T>) => Promise<T>;

const ungated: FiguresGate = (work) => work();

/** How one answer is read: how it waits for its block, and the gate its figure queries go through. */
export interface AnswerOptions {
  readonly policy?: SourcesPolicy | undefined;
  readonly gate?: FiguresGate | undefined;
}

interface Envelope {
  readonly period: { readonly from: string; readonly to: string; readonly days: number };
  readonly freshness: StatsFreshness;
  readonly generatedAt: string;
  readonly before?: RollupBefore;
  readonly sources?: AnswerSource[];
}

export interface StatsServiceOptions {
  /** Where a sources block that was late or failed is noted, at most once a minute. */
  readonly logger?: { error(line: string): void } | undefined;
  readonly clock?: () => number;
  readonly sourcesGraceMs?: number;
  readonly sourcesDeadlineMs?: number;
}

export interface StatsReader {
  /** One scan of `source` summed per grouping, one list of rows per grouping in the order given. */
  rollup(
    source: RollupSource,
    filter: RollupFilter,
    groupings: Groupings,
    options?: RollupReadOptions,
  ): Promise<RollupRow[][]>;
  /** The legs of one train number from the leg rollups, in one statement (`readTrainSegments`). */
  trainSegments(filter: SegmentFilter): Promise<TrainSegments>;
  station(id: string): Promise<StationIdentity | null>;
  stationNames(ids: readonly string[]): Promise<Map<string, string>>;
  landNames(): Promise<Map<string, string>>;
  operatorNames(ids: readonly string[]): Promise<Map<string, string>>;
  refreshedAt(): Promise<Date | null>;
  /**
   * The sources block of the stop rows in scope, read while the answer waits; a reader without it answers without
   * the block.
   */
  sources?(scope: ObservationScope, range: ObservationRange, ask: SourcesAsk): Promise<ReadSources>;
}

const FEED_VERSIONS_TTL_MS = 10 * 60_000;

/**
 * The statistics read from the database. Every statement of a sources block, the rows in scope, the timetable
 * versions and the `source` table, goes through one lane (`ReadLane`) on a connection of its own.
 */
export class DatabaseStatsReader implements StatsReader {
  private readonly db: Kysely<DB>;
  private readonly observed: ObservationSources;
  private readonly versions: LaneHeld<ReadonlyMap<number, FeedVersionRow>>;
  private readonly catalog: LaneHeld<ReadonlyMap<string, SourceRow>>;
  constructor(
    db: Kysely<DB>,
    now: () => number = Date.now,
    lane: ReadLane = new ReadLane(),
    elapsed: () => number = monotonicNow,
  ) {
    this.db = db;
    this.observed = new ObservationSources(db, { now, elapsed, lane });
    this.versions = new LaneHeld(
      lane,
      async (timeoutMs) =>
        new Map((await readFeedVersions(db, timeoutMs)).map((row) => [row.id, row])),
      FEED_VERSIONS_TTL_MS,
      elapsed,
    );
    this.catalog = new LaneHeld(
      lane,
      (timeoutMs) =>
        withStatementTimeout(db, timeoutMs, async (trx) => {
          const rows = await databaseSourceRows(trx)();
          return new Map(rows.map((row) => [row.id, row]));
        }),
      SOURCE_CATALOG_TTL_MS,
      elapsed,
    );
  }
  async sources(
    scope: ObservationScope,
    range: ObservationRange,
    ask: SourcesAsk,
  ): Promise<ReadSources> {
    const [observed, versions, rows] = await Promise.all([
      this.observed.rows(scope, range, ask),
      this.versions.get(ask.wait),
      this.catalog.get(ask.wait),
    ]);
    return {
      sources: sourcesBlock(observationUses(observed.rows, versions), rows),
      stale: observed.stale,
    };
  }
  rollup(
    source: RollupSource,
    filter: RollupFilter,
    groupings: Groupings,
    options?: RollupReadOptions,
  ) {
    return readRollupSets(this.db, source, filter, groupings, options);
  }
  trainSegments(filter: SegmentFilter) {
    return readTrainSegments(this.db, filter);
  }
  station(id: string) {
    return readStation(this.db, id);
  }
  stationNames(ids: readonly string[]) {
    return readStationNames(this.db, ids);
  }
  landNames() {
    return readLandNames(this.db);
  }
  operatorNames(ids: readonly string[]) {
    return readOperatorNames(this.db, ids);
  }
  refreshedAt() {
    return readRollupRefreshedAt(this.db);
  }
}

export type RhythmTarget =
  | { readonly kind: "network" }
  | { readonly kind: "land"; readonly landCode: StatsLandCode }
  | { readonly kind: "station"; readonly stopPlaceId: string };

export interface StatsRange {
  readonly from: string;
  readonly to: string;
  readonly categories?: readonly TrainCategory[] | undefined;
  /** The instant asked for, as the whole Berlin hour it is in, when it lies inside the period. */
  readonly before?: RollupBefore | undefined;
}

export function daysIn(from: string, to: string): number {
  return (
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
  );
}

const CATEGORY_SET: ReadonlySet<string> = new Set(TRAIN_CATEGORIES);

function categoryOf(value: string | number | null | undefined): TrainCategory | null {
  return typeof value === "string" && CATEGORY_SET.has(value) ? (value as TrainCategory) : null;
}

function text(value: string | number | null | undefined): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

const NO_SEGMENTS: TrainSegments = { groups: [], runs: 0, patternRuns: 0, pairs: 0, rows: [] };
const NO_HISTOGRAM: RollupReadOptions = { histogram: false };

/** A train number or line name rarely has more than a few groups; the busiest are kept. */
export const STATS_MAX_RUN_GROUPS = 20;

const single = (rows: readonly RollupRow[]) => rows[0] ?? { ...EMPTY_TOTALS, key: {} };

function filterOf(range: StatsRange): RollupFilter {
  return {
    from: range.from,
    to: range.to,
    categories: range.categories,
    ...(range.before ? { before: range.before } : {}),
  };
}

function byCategory(rows: readonly RollupRow[]) {
  return rows.map((row) => ({
    category: categoryOf(row.key.category_code),
    summary: summarize(row),
  }));
}

function byDay(rows: readonly RollupRow[], partial: ReadonlySet<string> = new Set()) {
  return rows.map((row) => {
    const day = String(row.key.day);
    return daySummary(day, row, partial.has(day));
  });
}

/** Days are told whole or partial only in periods this long: longer ones would read every hour of the network. */
const PARTIAL_DAYS_MAX = 31;

function byHour(rows: readonly RollupRow[]) {
  return rows
    .filter((row) => typeof row.key.local_hour === "number")
    .map((row) => hourSummary(row.key.local_hour as number, row));
}

/** Statistics read from the WP-2.7 rollups only, shaped into the `@gerlines/schema/stats` contract. */
export class StatsService {
  private readonly reader: StatsReader;
  private readonly now: () => number;
  private readonly clock: () => number;
  private readonly graceMs: number;
  private readonly deadlineMs: number;
  private readonly log: (line: string) => void;
  constructor(
    reader: StatsReader,
    now: () => number = Date.now,
    {
      logger,
      clock = performance.now.bind(performance),
      sourcesGraceMs = SOURCES_GRACE_MS,
      sourcesDeadlineMs = SOURCES_DEADLINE_MS,
    }: StatsServiceOptions = {},
  ) {
    this.reader = reader;
    this.now = now;
    this.clock = clock;
    this.graceMs = sourcesGraceMs;
    this.deadlineMs = sourcesDeadlineMs;
    this.log = throttledLog((line) => logger?.error(line), clock);
  }

  /**
   * The answer's sources block, or nothing: from a reader that cannot tell its sources, for the policy `none`, once
   * `signal` aborts, and when its read fails or is not ready `graceMs` after the figures are (policy `grace`), or
   * `deadlineMs` after the answer began. The block never fails or holds up the figures beyond that. The reader is
   * told how long the answer still waits: a read it has not started by then is never started.
   */
  private async sourcesOf(
    scope: ObservationScope,
    range: StatsRange,
    figures: Promise<unknown>,
    started: number,
    { policy = "grace", signal }: { policy?: SourcesPolicy; signal?: AbortSignal } = {},
  ): Promise<SourcesOutcome> {
    if (!this.reader.sources || policy === "none" || signal?.aborted) return { stale: false };
    let waiting = true;
    const until = started + this.deadlineMs;
    const wait: SourcesWait = { remainingMs: () => (waiting ? until - this.clock() : 0) };
    const read = this.reader.sources(scope, range, { wait }).then(
      (found) => ({ found }),
      (error: unknown) => ({ error }),
    );
    const timers: ReturnType<typeof setTimeout>[] = [];
    const late = new Promise<{ late: true } | { stopped: true }>((resolve) => {
      const give = () => resolve({ late: true });
      timers.push(setTimeout(give, Math.max(0, until - this.clock())));
      figures.then(() => {
        if (waiting && policy === "grace") timers.push(setTimeout(give, this.graceMs));
      }, give);
      signal?.addEventListener("abort", () => resolve({ stopped: true }), { once: true });
    });
    const outcome = await Promise.race([read, late]);
    waiting = false;
    for (const timer of timers) clearTimeout(timer);
    if ("stopped" in outcome) return { stale: false };
    if ("found" in outcome) {
      const { sources, stale } = outcome.found;
      return { sources: stale ? markStale(sources) : sources, stale };
    }
    const what = `stats sources of ${scope.kind} ${range.from} to ${range.to}`;
    const then = policy === "deadline" ? "refused" : "answered without them";
    this.log(
      "late" in outcome
        ? `${what} not ready in time: ${then}`
        : `${what} failed: ${outcome.error instanceof Error ? outcome.error.message : String(outcome.error)}: ${then}`,
    );
    if (policy === "deadline") throw new SourcesLateError();
    return { stale: false };
  }

  /**
   * The sources block of several train numbers' statistics over `range`, every operator and category, in one read,
   * waiting for it as `policy` says while `figures` are read; the reliability of a journey's legs names it.
   */
  trainsSources(
    numbers: readonly string[],
    range: StatsRange,
    figures: Promise<unknown>,
    policy: SourcesPolicy = "grace",
  ): Promise<SourcesOutcome> {
    return this.sourcesOf({ kind: "trains", trainNumbers: numbers }, range, figures, this.clock(), {
      policy,
    });
  }

  /**
   * The figures and the refresh time read inside `gate`, and the sources block started with them, or for a scope
   * drawn from the figures once they are read. The block is waited for, as
   * `sourcesOf` says, only after the gate is left: the gate's slots are held for the figure queries alone, never for
   * the wait, since the block's reads go through the lane on a connection of their own. Figures of null (a station
   * that does not exist) stop the block.
   */
  private async answer<F>(
    range: StatsRange,
    scope: ObservationScope | ((figures: F) => ObservationScope),
    { policy = "grace", gate = ungated }: AnswerOptions,
    readFigures: () => Promise<F>,
  ): Promise<{ envelope: Envelope; figures: F }> {
    const started = this.clock();
    const stop = new AbortController();
    let block: Promise<SourcesOutcome> = Promise.resolve({ stale: false });
    const blockOf = (target: ObservationScope, figures: Promise<unknown>) =>
      this.sourcesOf(target, range, figures, started, { policy, signal: stop.signal });
    let read: [Date | null, F];
    try {
      read = await gate(() => {
        const refreshed = this.reader.refreshedAt();
        const figures = readFigures();
        block =
          typeof scope === "function"
            ? figures.then((found) => blockOf(scope(found), Promise.resolve()))
            : blockOf(scope, figures);
        block.catch(() => undefined);
        return Promise.all([refreshed, figures]);
      });
    } catch (error) {
      stop.abort();
      throw error;
    }
    const [refreshed, figures] = read;
    if (figures === null) stop.abort();
    const outcome = await block;
    return { envelope: this.envelopeOf(range, refreshed, outcome), figures };
  }

  private envelopeOf(range: StatsRange, refreshed: Date | null, outcome: SourcesOutcome): Envelope {
    const freshness: StatsFreshness = {
      refreshedAt: refreshed ? refreshed.toISOString() : null,
      maxLagMinutes: STATS_MAX_LAG_MINUTES,
      note: STATS_LAG_NOTE,
    };
    return {
      period: { from: range.from, to: range.to, days: daysIn(range.from, range.to) },
      freshness,
      generatedAt: new Date(this.now()).toISOString(),
      ...(range.before && range.before.day <= range.to ? { before: range.before } : {}),
      ...(outcome.sources ? { sources: outcome.sources } : {}),
    };
  }

  /** The finished days of the period the recording holds only in part; none for a long period. */
  private async partialDaysOf(range: StatsRange): Promise<ReadonlySet<string>> {
    const open = range.before?.day ?? localDate(this.now());
    const last = addDays(open, -1);
    const to = range.to >= open ? last : range.to;
    if (to < range.from || daysIn(range.from, to) > PARTIAL_DAYS_MAX) return new Set();
    const [rows = []] = await this.reader.rollup(
      "land_category_hour",
      { from: range.from, to, landCode: "germany" },
      [["day", "local_hour"]],
      NO_HISTOGRAM,
    );
    return partialDays(rows);
  }

  private async operators(rows: readonly RollupRow[]): Promise<Map<string, string>> {
    const ids = [
      ...new Set(rows.map((row) => text(row.key.operator_id)).filter((id) => id !== null)),
    ];
    return this.reader.operatorNames(ids);
  }

  async network(range: StatsRange, options: AnswerOptions = {}): Promise<StatsNetwork> {
    const filter = filterOf(range);
    const germany: RollupFilter = { ...filter, landCode: "germany" };
    const {
      envelope,
      figures: [[total = [], categories = []], [lands = []], [days = []], [hours = []], names],
    } = await this.answer(range, { kind: "network" }, options, () =>
      Promise.all([
        this.reader.rollup("land_category_day", germany, [[], ["category_code"]]),
        this.reader.rollup("land_category_day", filter, [["land_code"]]),
        this.reader.rollup("land_category_day", germany, [["day"]], NO_HISTOGRAM),
        this.reader.rollup("land_category_hour", germany, [["local_hour"]], NO_HISTOGRAM),
        this.reader.landNames(),
      ]),
    );
    const totals = single(total);
    const known: ReadonlySet<string> = new Set(STATS_LAND_CODES);
    const stopsOf = (code: string | null) =>
      lands.find((row) => (row.key.land_code ?? null) === code)?.n_stops ?? 0;
    return {
      kind: "network",
      ...envelope,
      categories: range.categories ? [...range.categories] : null,
      summary: summarize(totals),
      byCategory: byCategory(categories),
      byDay: byDay(days),
      byHour: byHour(hours),
      delayHistogram: delayHistogram(totals.delay_hist),
      byLand: lands
        .filter((row) => known.has(String(row.key.land_code)))
        .map((row) => {
          const code = row.key.land_code as StatsLandCode;
          return { landCode: code, name: names.get(code) ?? code, summary: summarize(row) };
        }),
      outsideGermany: { foreignStops: stopsOf("foreign"), unassignedStops: stopsOf(null) },
    };
  }

  async station(
    id: string,
    range: StatsRange,
    options: AnswerOptions = {},
  ): Promise<StatsStation | null> {
    const filter: RollupFilter = { ...filterOf(range), stopPlaceId: id };
    const { envelope, figures } = await this.answer(
      range,
      { kind: "station", stopPlaceId: id },
      options,
      async () => {
        const [station, partial] = await Promise.all([
          this.reader.station(id),
          this.partialDaysOf(range),
        ]);
        if (!station) return null;
        const [[total = [], categories = [], operatorRows = []], [days = []], [hours = []]] =
          await Promise.all([
            this.reader.rollup("station_day", filter, [[], ["category_code"], ["operator_id"]]),
            this.reader.rollup("station_day", filter, [["day"]], NO_HISTOGRAM),
            this.reader.rollup("station_hour", filter, [["local_hour"]], NO_HISTOGRAM),
          ]);
        const names = await this.operators(operatorRows);
        return { station, total, categories, operatorRows, days, hours, names, partial };
      },
    );
    if (!figures) return null;
    const { station, total, categories, operatorRows, days, hours, names, partial } = figures;
    const totals = single(total);
    return {
      kind: "station",
      ...envelope,
      categories: range.categories ? [...range.categories] : null,
      station,
      summary: summarize(totals),
      byCategory: byCategory(categories),
      byDay: byDay(days, partial),
      byHour: byHour(hours),
      delayHistogram: delayHistogram(totals.delay_hist),
      departures: {
        observed: totals.n_dep_observed ?? 0,
        punctual6: ratio(totals.n_dep_lt_6min ?? 0, totals.n_dep_observed ?? 0),
      },
      byOperator: operatorRows.map((row) => ({
        operator: operatorOf(row, names),
        summary: summarize(row),
      })),
    };
  }

  async land(
    code: StatsLandCode,
    range: StatsRange,
    options: AnswerOptions = {},
  ): Promise<StatsLand> {
    const filter: RollupFilter = { ...filterOf(range), landCode: code };
    const {
      envelope,
      figures: [[total = [], categories = []], [days = []], [hours = []], names],
    } = await this.answer(range, { kind: "land", landCode: code }, options, () =>
      Promise.all([
        this.reader.rollup("land_category_day", filter, [[], ["category_code"]]),
        this.reader.rollup("land_category_day", filter, [["day"]], NO_HISTOGRAM),
        this.reader.rollup("land_category_hour", filter, [["local_hour"]], NO_HISTOGRAM),
        this.reader.landNames(),
      ]),
    );
    const totals = single(total);
    return {
      kind: "land",
      ...envelope,
      categories: range.categories ? [...range.categories] : null,
      land: { code, name: names.get(code) ?? code },
      summary: summarize(totals),
      byCategory: byCategory(categories),
      byDay: byDay(days),
      byHour: byHour(hours),
      delayHistogram: delayHistogram(totals.delay_hist),
    };
  }

  /** Every hour of every service day in the period, for Germany, one Land or one station (null when unknown). */
  async rhythm(
    target: RhythmTarget,
    range: StatsRange,
    options: AnswerOptions = {},
  ): Promise<StatsRhythm | null> {
    const { envelope, figures } = await this.answer(
      range,
      target.kind === "network" ? { kind: "network" } : target,
      options,
      async () => {
        if (target.kind === "station" && !(await this.reader.station(target.stopPlaceId))) {
          return null;
        }
        const [rows = []] = await this.reader.rollup(
          target.kind === "station" ? "station_hour" : "land_category_hour",
          {
            ...filterOf(range),
            ...(target.kind === "station"
              ? { stopPlaceId: target.stopPlaceId }
              : { landCode: target.kind === "land" ? target.landCode : "germany" }),
          },
          [["day", "local_hour"]],
          NO_HISTOGRAM,
        );
        return rows;
      },
    );
    if (figures === null) return null;
    return {
      kind: "rhythm",
      ...envelope,
      land: target.kind === "land" ? target.landCode : null,
      station: target.kind === "station" ? target.stopPlaceId : null,
      cells: figures
        .filter((row) => typeof row.key.local_hour === "number")
        .map((row) => ({
          day: String(row.key.day),
          hour: row.key.local_hour as number,
          stops: row.n_stops,
          cancelled: row.n_cancelled,
          observedArrivals: row.n_observed_arr,
          under6: row.n_lt_6min_arr,
          under16: row.n_lt_16min_arr,
        })),
    };
  }

  /** The busiest stations of Germany or one Land in the period, by stops. */
  async stations(
    land: StatsLandCode | null,
    range: StatsRange,
    options: AnswerOptions = {},
  ): Promise<StatsStations> {
    const {
      envelope,
      figures: { rows, names },
    } = await this.answer(
      range,
      land === null ? { kind: "network" } : { kind: "land", landCode: land },
      options,
      async () => {
        const [found = []] = await this.reader.rollup(
          "station_day",
          { ...filterOf(range), landCode: land ?? "germany" },
          [["stop_place_id"]],
          { limit: STATS_STATIONS_MAX },
        );
        const ids = found.map((row) => String(row.key.stop_place_id));
        return { rows: found, names: await this.reader.stationNames(ids) };
      },
    );
    return {
      kind: "stations",
      ...envelope,
      land,
      stations: rows.flatMap((row) => {
        const id = String(row.key.stop_place_id);
        const name = names.get(id);
        return name === undefined ? [] : [{ id, name, summary: summarize(row) }];
      }),
    };
  }

  private async runGroups(
    source: "train_day" | "line_day",
    filter: RollupFilter,
    dimensions: readonly RollupGroupColumn[],
  ): Promise<StatsRunGroup[]> {
    const top = { by: dimensions, limit: STATS_MAX_RUN_GROUPS };
    const [[groups = []], [days = []]] = await Promise.all([
      this.reader.rollup(source, filter, [dimensions], { limit: STATS_MAX_RUN_GROUPS }),
      this.reader.rollup(source, { ...filter, top }, [[...dimensions, "day"]], NO_HISTOGRAM),
    ]);
    const names = await this.operators(groups);
    const keyOf = (row: RollupRow) =>
      dimensions.map((column) => String(row.key[column])).join("\u0000");
    const daysByGroup = new Map<string, RollupRow[]>();
    for (const row of days) {
      const list = daysByGroup.get(keyOf(row)) ?? [];
      list.push(row);
      daysByGroup.set(keyOf(row), list);
    }
    return groups.map((row) => ({
      operator: operatorOf(row, names),
      category: categoryOf(row.key.category_code),
      line: text(row.key.line_name),
      runs: row.n_runs ?? 0,
      summary: summarize(row),
      byDay: (daysByGroup.get(keyOf(row)) ?? []).map((day) => ({
        ...daySummary(String(day.key.day), day),
        runs: day.n_runs ?? 0,
      })),
      delayHistogram: delayHistogram(row.delay_hist),
    }));
  }

  async train(
    number: string,
    operatorId: string | null,
    range: StatsRange,
    options: AnswerOptions = {},
  ): Promise<StatsTrain> {
    const filter: RollupFilter = {
      ...filterOf(range),
      trainNumber: number,
      ...(operatorId ? { operatorId } : {}),
    };
    const { envelope, figures: groups } = await this.answer(
      range,
      { kind: "train", trainNumber: number, operatorId: operatorId ?? undefined },
      options,
      () => this.runGroups("train_day", filter, ["operator_id", "category_code", "line_name"]),
    );
    return { kind: "train", ...envelope, number, operatorId, groups };
  }

  /**
   * The segment profile of a train number (R-09) from `stat_segment` and `segment_day`: its most
   * frequent stop sequence in the period, then its other legs, against every train on each leg. The rollups hold
   * whole days: asked for an instant, only the days over by then count, and `period` names them; when no asked day
   * was over, the answer has no segments.
   */
  async trainSegments(
    number: string,
    operatorId: string | null,
    asked: StatsRange,
    options: AnswerOptions = {},
  ): Promise<StatsTrainSegments> {
    const finished = finishedDays(asked);
    const range = finished ?? { ...asked, before: undefined };
    const filter: SegmentFilter = {
      trainNumber: number,
      from: range.from,
      to: range.to,
      ...(range.categories ? { categories: range.categories } : {}),
      ...(operatorId ? { operatorId } : {}),
      limit: STATS_MAX_SEGMENTS,
    };
    const { envelope, figures: found } = await this.answer(
      range,
      (segments: TrainSegments) => ({
        kind: "legs",
        pairs: segments.rows.map((row) => [row.from_stop_place_id, row.to_stop_place_id] as const),
      }),
      options,
      async () => (finished ? this.reader.trainSegments(filter) : NO_SEGMENTS),
    );
    return {
      kind: "trainSegments",
      ...envelope,
      number,
      operatorId,
      categories: range.categories ? [...range.categories] : null,
      groups: found.groups.map((group, index) => ({
        category: categoryOf(group.category_code),
        operator:
          group.operator_id === null ? null : { id: group.operator_id, name: group.operator_name },
        runs: group.runs,
        shown: index === 0,
      })),
      route: { runs: found.runs, patternRuns: found.patternRuns },
      minRuns: STATS_SEGMENT_MIN_RUNS,
      note: STATS_SEGMENT_NOTE,
      gainBins: GAIN_BINS,
      segments: found.rows.map(segmentOf),
      truncated: found.pairs > found.rows.length,
    };
  }

  async line(
    line: string,
    operatorId: string | null,
    range: StatsRange,
    options: AnswerOptions = {},
  ): Promise<StatsLine> {
    const filter: RollupFilter = {
      ...filterOf(range),
      lineName: line,
      ...(operatorId ? { operatorId } : {}),
    };
    const { envelope, figures: groups } = await this.answer(
      range,
      { kind: "line", lineName: line, operatorId: operatorId ?? undefined },
      options,
      () => this.runGroups("line_day", filter, ["operator_id", "category_code", "line_name"]),
    );
    return { kind: "line", ...envelope, line, operatorId, groups };
  }
}

function operatorOf(row: RollupRow, names: ReadonlyMap<string, string>): StatsOperator | null {
  const id = text(row.key.operator_id);
  return id === null ? null : { id, name: names.get(id) ?? null };
}
