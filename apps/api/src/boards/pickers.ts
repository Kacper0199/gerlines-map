import { TRAIN_CATEGORIES, type TrainCategory } from "@gerlines/schema";
import type {
  RunningSort,
  RunningTrain,
  RunningTrains,
  StationListItem,
  StationSort,
  StationsAnswer,
} from "@gerlines/schema/pickers";
import {
  addDays,
  localDate,
  serviceDayReference,
  serviceInstant,
} from "@gerlines/schema/service-day";
import type { LineCatalogues } from "../lines/catalogue.ts";
import { isLongDistance } from "../lines/group.ts";
import { compactOf, wordsOf } from "../search/fold.ts";
import { samePlaceGroups, survivorFirst } from "../search/same-place.ts";
import { TIMETABLE_SOURCE } from "../search/timetable-source.ts";
import type { SourceCatalog, SourceUse } from "../stats/source-catalog.ts";
import { throttledLog } from "../throttled-log.ts";
import type { Background } from "./background.ts";
import { type DayRow, type DayTrips, type ServiceDay, tripsOf } from "./day-trips.ts";
import type { TimetableNetwork } from "./network.ts";
import { pageOf } from "./page.ts";
import {
  chosenStanding,
  readDrawnPatterns,
  readScheduledNext,
  readStandings,
  runningState,
  type ScheduledNext,
} from "./running.ts";
import { Memo, type PatternStop, stopsOf, type TimetableReader } from "./timetable.ts";

const MINUTE_MS = 60_000;
/** A train is looked for this long after its scheduled arrival. */
const LATE_S = 3 * 3_600;
const STATIONS_TTL_MS = 60 * MINUTE_MS;
/** How long after a minute begins its running trains are prepared, so its first observations are in. */
const WARM_AFTER_MS = 2_000;
const OPERATOR_FACETS_MAX = 40;
const RANK = new Map<string, number>(TRAIN_CATEGORIES.map((code, rank) => [code, rank]));
const collator = new Intl.Collator("de", { numeric: true, sensitivity: "base" });

/** The next scheduled call with the delay the train is known to have, as the feed names no stop ahead. */
function scheduledCall(
  stops: readonly PatternStop[],
  next: ScheduledNext | undefined,
  date: string,
  delayS: number | null,
): RunningTrain["next"] {
  const stop = next && stops[next.stopIndex];
  if (!stop) return null;
  const arrival = new Date(serviceInstant(date, next.arrivalS + (delayS ?? 0))).toISOString();
  return { stopPlaceId: stop.stopPlaceId, name: stop.name, arrival };
}

export interface RunningFilter {
  readonly q?: string | undefined;
  readonly categories?: readonly TrainCategory[] | undefined;
  readonly operator?: string | undefined;
  readonly sort: RunningSort;
}

export interface StationFilter {
  readonly q?: string | undefined;
  readonly land?: string | undefined;
  readonly sort: StationSort;
}

interface Running {
  readonly trains: readonly RunningTrain[];
  readonly sourceIds: readonly string[];
}

const ORDERS: Readonly<Record<RunningSort, (a: RunningTrain, b: RunningTrain) => number>> = {
  category: (a, b) =>
    (RANK.get(a.train.category) ?? 99) - (RANK.get(b.train.category) ?? 99) ||
    collator.compare(a.train.title, b.train.title),
  name: (a, b) => collator.compare(a.train.title, b.train.title),
  delay: (a, b) => (b.delaySeconds ?? -1e9) - (a.delaySeconds ?? -1e9),
  departure: (a, b) => (a.scheduledDeparture < b.scheduledDeparture ? -1 : 1),
  operator: (a, b) =>
    collator.compare(a.train.operator?.name ?? "~", b.train.operator?.name ?? "~") ||
    collator.compare(a.train.title, b.train.title),
};

function trainMatches(train: RunningTrain, q: string): boolean {
  const { title, productName, trainNumber, line } = train.train;
  const typed = compactOf(q);
  const names = [title, line ?? "", `${productName ?? ""}${trainNumber ?? ""}`, trainNumber ?? ""];
  if (names.some((name) => name !== "" && compactOf(name).startsWith(typed))) return true;
  const words = [title, train.origin.name, train.destination.name].flatMap(wordsOf);
  return wordsOf(q).every((word) => words.some((candidate) => candidate.startsWith(word)));
}

function counted(values: Iterable<string>): [string, number][] {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}

function runningFacets(
  trains: readonly RunningTrain[],
  filter: RunningFilter,
): RunningTrains["facets"] {
  const { categories, operator } = filter;
  const ofOperator = trains.filter(({ train }) => !operator || train.operator?.id === operator);
  const ofCategory = trains.filter(({ train }) => categories?.includes(train.category) ?? true);
  const names = new Map(
    trains.flatMap(({ train }) =>
      train.operator ? [[train.operator.id, train.operator.name] as const] : [],
    ),
  );
  return {
    categories: counted(ofOperator.map(({ train }) => train.category))
      .map(([category, count]) => ({ category: category as TrainCategory, trains: count }))
      .sort((a, b) => (RANK.get(a.category) ?? 99) - (RANK.get(b.category) ?? 99)),
    operators: counted(ofCategory.flatMap(({ train }) => train.operator?.id ?? []))
      .slice(0, OPERATOR_FACETS_MAX)
      .map(([id, count]) => ({ id, name: names.get(id) ?? id, trains: count })),
  };
}

/**
 * Biggest first is what the list shows beside each name: the trains of the day, most first; the station tier and the
 * long-distance trains only break a tie.
 */
export function biggestFirst(
  a: { readonly trains: number; readonly longDistance: number; readonly tier?: number | null },
  b: { readonly trains: number; readonly longDistance: number; readonly tier?: number | null },
): number {
  return b.trains - a.trains || (a.tier ?? 5) - (b.tier ?? 5) || b.longDistance - a.longDistance;
}

/** The trains running at an instant and the stations of the timetable, for the pickers. */
export class PickerService {
  private readonly deps: {
    readonly timetable: TimetableReader;
    readonly days: DayTrips;
    readonly catalog: Pick<SourceCatalog, "block">;
    readonly lines: Pick<LineCatalogues, "lineIdOf" | "prepare">;
    readonly background: Background;
    readonly logger: { error(line: string): void };
    readonly elapsed?: () => number;
    /** The clock of the map: the replay's in a recorded world. */
    readonly now?: () => number;
  };
  private readonly runs: Memo<Running>;
  private readonly stationLists: Memo<readonly StationListItem[]>;
  private readonly log: (line: string) => void;

  constructor(deps: PickerService["deps"]) {
    this.deps = deps;
    this.runs = new Memo(30, deps.elapsed);
    this.stationLists = new Memo(4, deps.elapsed);
    this.log = throttledLog((line) => deps.logger.error(line), deps.elapsed);
  }

  async running(
    atMs: number,
    filter: RunningFilter,
    cursor: string | undefined,
    limit: number,
  ): Promise<RunningTrains> {
    const minute = Math.floor(atMs / MINUTE_MS) * MINUTE_MS;
    const day = localDate(atMs);
    const version = await this.deps.timetable.version(day);
    const { trains, sourceIds } = await this.runningAt(minute);
    const { q, categories, operator } = filter;
    const named = q === undefined ? trains : trains.filter((train) => trainMatches(train, q));
    const order = ORDERS[filter.sort];
    const matching = named
      .filter(
        ({ train }) =>
          (categories?.includes(train.category) ?? true) &&
          (!operator || train.operator?.id === operator),
      )
      .sort((a, b) => order(a, b) || (a.train.tripInstanceId < b.train.tripInstanceId ? -1 : 1));
    const page = pageOf(matching, ({ train }) => train.tripInstanceId, filter, cursor, limit);
    return {
      at: new Date(atMs).toISOString(),
      timetableVersion: version.label,
      total: matching.length,
      trains: [...page.items],
      nextCursor: page.nextCursor,
      facets: runningFacets(named, filter),
      ...(await this.sources(version.label, day, sourceIds)),
    };
  }

  /** Builds what the first lines, board and picker answers at `atMs` need, without waiting for it. */
  warm(atMs: number): void {
    this.deps.lines.prepare(atMs);
    this.prepare(Math.floor(atMs / MINUTE_MS) * MINUTE_MS);
  }

  /**
   * Reads the running trains of each minute shortly after it begins, so Pick a train opened at the live minute answers
   * from memory; returns the stop. The wait is timed by the wall clock and the minute named by `now`, which match while
   * the map's clock runs at real speed (live, and a recorded world played at 1x); at another speed the read lands at
   * another second of the minute. One read a minute, about 0.3 to 0.6 s of the database, also with no visitor.
   */
  keepWarm(): () => void {
    const now = this.deps.now ?? Date.now;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const at = now();
      const wait = MINUTE_MS - (at % MINUTE_MS) + WARM_AFTER_MS;
      timer = setTimeout(
        () => {
          this.refresh(Math.floor(now() / MINUTE_MS) * MINUTE_MS);
          schedule();
        },
        wait % MINUTE_MS || MINUTE_MS,
      );
      timer.unref?.();
    };
    schedule();
    return () => clearTimeout(timer);
  }

  /** Whether the running trains of the minute of `atMs` are in memory or being read. */
  holdsMinute(atMs: number): boolean {
    const minute = String(Math.floor(atMs / MINUTE_MS) * MINUTE_MS);
    return this.runs.holds((key) => key === minute);
  }

  private prepare(minute: number): void {
    if (this.holdsMinute(minute)) return;
    this.deps.background.run("running trains of the next minute", () => this.runningAt(minute));
  }

  private refresh(minute: number): void {
    this.deps.background.run("running trains of the live minute", () =>
      this.runs.reload(String(minute), MINUTE_MS, () => this.readRunning(minute)),
    );
  }

  private runningAt(minute: number): Promise<Running> {
    return this.runs.get(String(minute), MINUTE_MS, () => this.readRunning(minute));
  }

  private async readRunning(at: number): Promise<Running> {
    this.deps.lines.prepare(at);
    const today = localDate(at);
    const days = await Promise.all(
      [addDays(today, -1), today].map((date) =>
        this.deps.days.of(date).catch((error: unknown) => {
          if (date === today) throw error;
          return null;
        }),
      ),
    );
    const sourceIds = new Set<string>();
    const trains = await Promise.all(
      days.flatMap((day) => (day ? this.runningOf(day, at, sourceIds) : [])),
    );
    return { trains: trains.flat(), sourceIds: [...sourceIds] };
  }

  private async runningOf(
    day: ServiceDay,
    at: number,
    sourceIds: Set<string>,
  ): Promise<RunningTrain[]> {
    const atS = (at - serviceDayReference(day.date)) / 1000;
    const trips = tripsOf(
      day,
      day.rows.filter((row) => row.departureS <= atS && row.arrivalS + LATE_S > atS),
    );
    if (trips.length === 0) return [];
    const { db } = this.deps.timetable;
    const [standings, drawn] = await Promise.all([
      readStandings(
        db,
        trips.map((trip) => ({ ...trip, lastIndex: lastStopIndex(day.network, trip.patternId) })),
        at,
      ),
      readDrawnPatterns(db, day.network.version, [
        ...new Set(trips.map(({ patternId }) => patternId)),
      ]),
    ]);
    const running = trips.flatMap((trip) => {
      const own = standings.get(trip.tripInstanceId) ?? [];
      const standing = chosenStanding(trip.train.category, own, at);
      const stops = stopsOf(day.network, trip.patternId);
      const state = runningState(trip, stops, standing, at);
      if (state && standing) sourceIds.add(standing.sourceId);
      return state ? [{ trip, stops, state }] : [];
    });
    const scheduled = await readScheduledNext(
      db,
      day.network.version,
      running
        .filter(({ state }) => state.next === null)
        .map(({ trip, state }) => ({
          tripKey: trip.tripKey,
          afterS: Math.floor(atS - (state.delaySeconds ?? 0)),
        })),
    );
    return running.map(({ trip, stops, state }) => ({
      train: {
        tripInstanceId: trip.tripInstanceId,
        serviceDate: trip.serviceDate,
        ...trip.train,
        lineId: this.deps.lines.lineIdOf(trip.version, trip.routeKey),
      },
      origin: trip.origin,
      destination: trip.destination,
      scheduledDeparture: new Date(trip.departure).toISOString(),
      scheduledArrival: new Date(trip.arrival).toISOString(),
      delaySeconds: state.delaySeconds,
      next:
        state.next ??
        scheduledCall(stops, scheduled.get(trip.tripKey), day.date, state.delaySeconds),
      onMap: drawn.has(trip.patternId),
    }));
  }

  async stations(
    atMs: number,
    filter: StationFilter,
    cursor: string | undefined,
    limit: number,
  ): Promise<StationsAnswer> {
    const day = localDate(atMs);
    const version = await this.deps.timetable.version(day);
    const all = await this.stationLists.get(`${version.id}:${day}`, STATIONS_TTL_MS, () =>
      this.readStations(day),
    );
    const words = filter.q === undefined ? [] : wordsOf(filter.q);
    const named = all.filter((station) => {
      const own = words.length === 0 ? [] : wordsOf(station.name);
      return words.every((word) => own.some((candidate) => candidate.startsWith(word)));
    });
    const matching = named
      .filter(({ land }) => !filter.land || land === filter.land)
      .sort(
        (a, b) =>
          (filter.sort === "size" ? biggestFirst(a, b) : collator.compare(a.name, b.name)) ||
          (a.id < b.id ? -1 : 1),
      );
    const page = pageOf(matching, ({ id }) => id, { filter, day }, cursor, limit);
    return {
      at: new Date(atMs).toISOString(),
      serviceDate: day,
      timetableVersion: version.label,
      total: matching.length,
      stations: [...page.items],
      nextCursor: page.nextCursor,
      facets: {
        lands: counted(named.flatMap(({ land }) => land ?? [])).map(([land, count]) => ({
          land,
          stations: count,
        })),
      },
      ...(await this.sources(version.label, day, [])),
    };
  }

  private async sources(
    version: string,
    day: string,
    observations: readonly string[],
  ): Promise<Pick<RunningTrains, "sources">> {
    const uses: SourceUse[] = [
      { id: TIMETABLE_SOURCE, role: "timetable", version, from: day, to: day },
      ...observations.map((id) => ({ id, role: "observations" as const, from: day, to: day })),
    ];
    try {
      return { sources: await this.deps.catalog.block(uses) };
    } catch (error) {
      this.log(`picker sources failed: ${error instanceof Error ? error.message : String(error)}`);
      return {};
    }
  }

  /** Stations with their stop places joined by `station_tier`; by stop place where the version has no tiers. */
  private async readStations(date: string): Promise<StationListItem[]> {
    const { network, rows } = await this.deps.days.of(date);
    return stationItems(network, rows);
  }
}

/** The index of the last stop of a pattern, as realtime numbers the stops; -1 for an unknown pattern. */
export function lastStopIndex(
  network: Pick<TimetableNetwork, "patterns">,
  patternId: string,
): number {
  return (network.patterns.get(patternId)?.length ?? 0) - 1;
}

type CallCounts = Map<number, { trains: number; longDistance: number }>;

function callCounts(
  network: TimetableNetwork,
  patterns: Iterable<{ patternId: string; trains: number; longDistance: number }>,
  stationOf: ReadonlyMap<number, number>,
): CallCounts {
  const counts: CallCounts = new Map();
  for (const { patternId, trains, longDistance } of patterns) {
    const called = (network.patterns.get(patternId) ?? []).map((at) => stationOf.get(at) ?? at);
    for (const station of new Set(called)) {
      const held = counts.get(station) ?? { trains: 0, longDistance: 0 };
      held.trains += trains;
      held.longDistance += longDistance;
      counts.set(station, held);
    }
  }
  return counts;
}

/**
 * The stations of `station_tier` that stand for others: stations of one display name within 250 m are one, under the
 * station of the tier, else the busiest (Decin vychod is two rows, one with a train of the reference day).
 */
function joinedPlaces(network: TimetableNetwork, counts: CallCounts): Map<number, number> {
  const located = [...counts.keys()].flatMap((index) => {
    const place = network.places[index];
    return place && place.lon !== null && place.lat !== null
      ? [{ index, id: place.id, name: place.name, lon: place.lon, lat: place.lat }]
      : [];
  });
  const joined = new Map<number, number>();
  for (const group of samePlaceGroups(located)) {
    if (group.length < 2) continue;
    const trains = (index: number) => counts.get(index)?.trains ?? 0;
    const facts = ({ index, id }: { index: number; id: string }) => ({
      id,
      tierStation: network.stations.has(index),
      trains: trains(index),
    });
    const [first, ...others] = group.sort((a, b) => survivorFirst(facts(a), facts(b)));
    for (const other of others) if (first) joined.set(other.index, first.index);
  }
  return joined;
}

/** Every station a train of the day calls at, each train counted once per station. */
export function stationItems(
  network: TimetableNetwork,
  rows: readonly Pick<DayRow, "patternId" | "category">[],
): StationListItem[] {
  const stationOf = new Map<number, number>();
  for (const [station, { members }] of network.stations) {
    for (const member of members) stationOf.set(member, station);
  }
  const patterns = new Map<string, { patternId: string; trains: number; longDistance: number }>();
  for (const { patternId, category } of rows) {
    const held = patterns.get(patternId) ?? { patternId, trains: 0, longDistance: 0 };
    held.trains += 1;
    if (isLongDistance(category)) held.longDistance += 1;
    patterns.set(patternId, held);
  }
  let counts = callCounts(network, patterns.values(), stationOf);
  const joined = joinedPlaces(network, counts);
  if (joined.size > 0) {
    for (const [member, station] of stationOf) {
      const into = joined.get(station);
      if (into !== undefined) stationOf.set(member, into);
    }
    for (const [station, into] of joined) stationOf.set(station, into);
    counts = callCounts(network, patterns.values(), stationOf);
  }
  return [...counts].flatMap(([station, count]) => {
    const place = network.places[station];
    if (!place || place.lon === null || place.lat === null) return [];
    const { id, name, eva, lon, lat, land } = place;
    return [
      {
        id,
        name,
        eva,
        lon,
        lat,
        land,
        tier: network.stations.get(station)?.tier ?? null,
        ...count,
      },
    ];
  });
}
