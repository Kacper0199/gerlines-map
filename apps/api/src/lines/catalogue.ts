import type { DB } from "@gerlines/db";
import { TRAIN_CATEGORIES, type TrainCategory } from "@gerlines/schema";
import type { LineColour, LineSummary } from "@gerlines/schema/lines";
import { routeProduct } from "@gerlines/schema/products";
import { localDate, serviceInstant } from "@gerlines/schema/service-day";
import { type Kysely, sql } from "kysely";
import type { Background } from "../boards/background.ts";
import type { DayRow, DayTrips, ServiceDay } from "../boards/day-trips.ts";
import type { NetworkPlace, TimetableNetwork } from "../boards/network.ts";
import { Memo, type TimetableReader, type TimetableVersion } from "../boards/timetable.ts";
import { monotonicNow } from "../monotonic.ts";
import { isMissingTable } from "../search/timetable-source.ts";
import {
  commonest,
  directionsOf,
  displayNameOf,
  isLongDistance,
  lineKeyOf,
  mainPattern,
  type RoutePattern,
  slugOf,
  splitByStops,
} from "./group.ts";

export interface CataloguePlace extends NetworkPlace {
  readonly lon: number;
  readonly lat: number;
}

export interface ShapeFacts {
  readonly hash: string;
  readonly lengthM: number;
  readonly measured: boolean;
}

/** One line with what its detail, profile and trips read. */
export interface CatalogueLine {
  readonly summary: LineSummary;
  readonly patterns: readonly RoutePattern[];
  readonly directions: readonly [readonly RoutePattern[], readonly RoutePattern[]];
  /** The run whose stops are the direction's stops; undefined for a direction without runs. */
  readonly mains: readonly [RoutePattern, RoutePattern | undefined];
  /** Every stop place of the line, as indexes of the catalogue's places. */
  readonly stops: ReadonlySet<number>;
}

export interface LineCatalogue {
  readonly version: TimetableVersion;
  readonly serviceDate: string;
  readonly places: readonly (CataloguePlace | undefined)[];
  readonly lines: readonly CatalogueLine[];
  readonly shapes: ReadonlyMap<string, ShapeFacts>;
  readonly byId: ReadonlyMap<string, CatalogueLine>;
  readonly byRoute: ReadonlyMap<string, CatalogueLine>;
}

const CATEGORIES: ReadonlySet<string> = new Set(TRAIN_CATEGORIES);
const CATALOGUE_TTL_MS = 60 * 60_000;
const CATALOGUES_MAX = 3;

const categoryOf = (code: string) => (CATEGORIES.has(code) ? code : "other") as TrainCategory;

interface ColourRow {
  operator_id: string | null;
  delfi_agency_key: string | null;
  line_name: string;
  background: string;
  text: string;
  border: string | null;
  shape: string;
  source_id: string;
}

async function readShapes(
  db: Kysely<DB>,
  version: number,
  patterns: readonly string[],
): Promise<Map<string, ShapeFacts>> {
  const result = await sql<{ pattern: string; hash: string; length: number; method: string }>`
    SELECT ps.trip_pattern_id::text AS pattern, ps.shape_hash AS hash, s.length_m AS length, s.method
      FROM trip_pattern_shape ps JOIN shape_pattern s ON s.shape_hash = ps.shape_hash
     WHERE ps.feed_version_id = ${version} AND ps.trip_pattern_id = ANY(${[...patterns]}::uuid[])`.execute(
    db,
  );
  return new Map(
    result.rows.map((row) => [
      row.pattern,
      { hash: row.hash, lengthM: row.length, measured: row.method !== "straight" },
    ]),
  );
}

async function readColours(db: Kysely<DB>): Promise<ColourRow[]> {
  try {
    const result = await sql<ColourRow>`
      SELECT operator_id, delfi_agency_key, line_name, background_hex AS background, text_hex AS text,
             border_hex AS border, shape, source_id
        FROM line_colour ORDER BY line_colour_id`.execute(db);
    return result.rows;
  } catch (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }
}

const compact = (name: string) => name.replace(/\s+/gu, "").toUpperCase();

function colourOf(
  patterns: readonly RoutePattern[],
  colours: ReadonlyMap<string, ColourRow>,
): LineColour | null {
  for (const pattern of patterns) {
    const name = compact(pattern.rawName);
    const row =
      colours.get(`o:${pattern.operatorId}:${name}`) ??
      colours.get(`a:${pattern.agencyKey}:${name}`);
    if (row) {
      return {
        background: row.background,
        text: row.text,
        border: row.border,
        shape: row.shape,
        sourceId: row.source_id,
      };
    }
  }
  return null;
}

interface Draft {
  readonly patterns: readonly RoutePattern[];
  readonly base: string;
  readonly anchor: string;
  readonly trips: number;
}

/** The line's largest station in the whole network among the stops most of its trips serve: the same next week. */
function anchorOf(
  patterns: readonly RoutePattern[],
  traffic: readonly number[],
  places: readonly (CataloguePlace | undefined)[],
): string {
  const served = new Map<number, number>();
  let trips = 0;
  for (const pattern of patterns) {
    trips += pattern.allTrips;
    for (const stop of new Set(pattern.stops)) {
      served.set(stop, (served.get(stop) ?? 0) + pattern.allTrips);
    }
  }
  const often = [...served].filter(([, count]) => count * 2 >= trips).map(([stop]) => stop);
  const choice = (often.length > 0 ? often : [...served.keys()]).sort(
    (a, b) => (traffic[b] ?? 0) - (traffic[a] ?? 0) || a - b,
  )[0];
  return slugOf(places[choice ?? 0]?.name ?? "") || "line";
}

/** Line ids: name and main operator, with the anchor behind them where two lines would share an id. */
export function withIds(drafts: readonly Draft[]): Map<Draft, string> {
  const byBase = new Map<string, Draft[]>();
  for (const draft of drafts) byBase.set(draft.base, [...(byBase.get(draft.base) ?? []), draft]);
  const ids = new Map<Draft, string>();
  for (const [base, group] of byBase) {
    const taken = new Set<string>();
    for (const draft of [...group].sort((a, b) => b.trips - a.trips)) {
      const wanted = group.length === 1 ? base : `${base}.${draft.anchor}`;
      let id = wanted;
      for (let count = 2; taken.has(id); count += 1) id = `${wanted}-${count}`;
      taken.add(id);
      ids.set(draft, id);
    }
  }
  return ids;
}

function operatorsOf(patterns: readonly RoutePattern[]): LineSummary["operators"] {
  const byId = new Map<
    string,
    { id: string | null; name: string | null; today: number; all: number }
  >();
  for (const pattern of patterns) {
    const key = pattern.operatorId ?? "";
    const held = byId.get(key) ?? {
      id: pattern.operatorId,
      name: pattern.operatorName,
      today: 0,
      all: 0,
    };
    held.today += pattern.tripsToday;
    held.all += pattern.allTrips;
    byId.set(key, held);
  }
  return [...byId.values()]
    .sort((a, b) => b.all - a.all || (a.id ?? "").localeCompare(b.id ?? ""))
    .map(({ id, name, today }) => ({ id, name, tripsToday: today }));
}

function lineOf(
  id: string,
  patterns: readonly RoutePattern[],
  context: {
    readonly places: readonly (CataloguePlace | undefined)[];
    readonly shapes: ReadonlyMap<string, ShapeFacts>;
    readonly colours: ReadonlyMap<string, ColourRow>;
    readonly serviceDate: string;
  },
): CatalogueLine | null {
  const { places, shapes, serviceDate } = context;
  const { patterns: directions } = directionsOf(patterns);
  const main0 = mainPattern(directions[0]);
  const main1 = directions[1].length > 0 ? mainPattern(directions[1]) : undefined;
  const stops = new Set(patterns.flatMap((pattern) => pattern.stops));
  const known = [...stops].flatMap((stop) => places[stop] ?? []);
  const from = places[main0.stops[0] ?? -1];
  const to = places[main0.stops.at(-1) ?? -1];
  if (!from || !to || known.length === 0) return null;
  const trips = (pattern: RoutePattern) => pattern.allTrips;
  const category = commonest(patterns, (pattern) => pattern.category, trips) ?? "other";
  const rawName = commonest(patterns, (pattern) => pattern.rawName, trips) ?? main0.rawName;
  const product = commonest(patterns, (pattern) => pattern.product, trips) ?? routeProduct(rawName);
  const landCounts = new Map<string, number>();
  for (const { land } of known) if (land) landCounts.set(land, (landCounts.get(land) ?? 0) + 1);
  const seconds = (values: (number | null)[], pick: (...all: number[]) => number) => {
    const real = values.filter((value) => value !== null);
    return real.length === 0
      ? null
      : new Date(serviceInstant(serviceDate, pick(...real))).toISOString();
  };
  const shape = shapes.get(main0.patternId);
  const place = ({ id: stopPlaceId, name }: CataloguePlace) => ({ stopPlaceId, name });
  return {
    summary: {
      id,
      name: displayNameOf(rawName, product),
      rawName,
      productName: product,
      category: categoryOf(category),
      foreign: patterns.every((pattern) => pattern.foreign),
      operators: operatorsOf(patterns),
      termini: [place(from), place(to)],
      lands: [...landCounts]
        .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
        .map(([land]) => land),
      colour: colourOf(patterns, context.colours),
      stops: stops.size,
      lengthKm: shape?.measured ? Math.round(shape.lengthM / 100) / 10 : null,
      tripsToday: patterns.reduce((sum, pattern) => sum + pattern.tripsToday, 0),
      firstDeparture: seconds(
        patterns.map((pattern) => pattern.firstDepartureS),
        Math.min,
      ),
      lastArrival: seconds(
        patterns.map((pattern) => pattern.lastArrivalS),
        Math.max,
      ),
      bbox: [
        Math.min(...known.map(({ lon }) => lon)),
        Math.min(...known.map(({ lat }) => lat)),
        Math.max(...known.map(({ lon }) => lon)),
        Math.max(...known.map(({ lat }) => lat)),
      ],
    },
    patterns,
    directions,
    mains: [main0, main1],
    stops,
  };
}

interface DayCount {
  trips: number;
  firstDepartureS: number;
  lastDepartureS: number;
  lastArrivalS: number;
}

/** The trips of the day per route and pattern. */
function countsOf(rows: readonly DayRow[]): Map<string, DayCount> {
  const counts = new Map<string, DayCount>();
  for (const { routeKey, patternId, category, departureS, arrivalS } of rows) {
    const key = `${routeKey}|${patternId}|${category}`;
    const held = counts.get(key);
    if (!held) {
      counts.set(key, {
        trips: 1,
        firstDepartureS: departureS,
        lastDepartureS: departureS,
        lastArrivalS: arrivalS,
      });
      continue;
    }
    held.trips += 1;
    held.firstDepartureS = Math.min(held.firstDepartureS, departureS);
    held.lastDepartureS = Math.max(held.lastDepartureS, departureS);
    held.lastArrivalS = Math.max(held.lastArrivalS, arrivalS);
  }
  return counts;
}

/** The patterns that belong to a line by the key of its name, and the trips per stop place over every pattern. */
export function groupedPatterns(
  network: TimetableNetwork,
  rows: readonly DayRow[],
): { byKey: Map<string, RoutePattern[]>; traffic: number[] } {
  const counts = countsOf(rows);
  const traffic = new Array<number>(network.places.length).fill(0);
  const byKey = new Map<string, RoutePattern[]>();
  for (const { route, patternId, trips, ...facts } of network.routePatterns) {
    const stops = (network.patterns.get(patternId) ?? []).filter(
      (stop) => typeof network.places[stop]?.lon === "number",
    );
    for (const stop of stops) traffic[stop] = (traffic[stop] ?? 0) + trips;
    const key = lineKeyOf(route.name, facts.category);
    if (key === null || stops.length < 2) continue;
    const today = counts.get(`${route.routeKey}|${patternId}|${facts.category}`);
    const group = byKey.get(key) ?? [];
    group.push({
      routeKey: route.routeKey,
      patternId,
      rawName: route.name?.trim() ?? "",
      operatorId: route.operatorId,
      operatorName: route.operatorName,
      agencyKey: route.agencyKey,
      ...facts,
      allTrips: trips,
      tripsToday: today?.trips ?? 0,
      firstDepartureS: today?.firstDepartureS ?? null,
      lastDepartureS: today?.lastDepartureS ?? null,
      lastArrivalS: today?.lastArrivalS ?? null,
      stops,
    });
    byKey.set(key, group);
  }
  return { byKey, traffic };
}

const placed = (place: NetworkPlace): CataloguePlace | undefined =>
  place.lon === null || place.lat === null
    ? undefined
    : { ...place, lon: place.lon, lat: place.lat };

/** Builds the lines of a timetable version with their trips on one service day. */
export async function buildCatalogue(
  db: Kysely<DB>,
  version: TimetableVersion,
  day: ServiceDay,
): Promise<LineCatalogue> {
  const { network, date: serviceDate } = day;
  const places = network.places.map(placed);
  const colourRows = await readColours(db);
  const { byKey, traffic } = groupedPatterns(network, day.rows);
  const drafts = [...byKey].flatMap(([key, patterns]) =>
    splitByStops(patterns, key.startsWith("#")).map((group): Draft => {
      const operator = operatorsOf(group)[0]?.id ?? "unknown";
      return {
        patterns: group,
        base: `${slugOf(key) || "line"}.${operator}`,
        anchor: anchorOf(group, traffic, places),
        trips: group.reduce((sum, pattern) => sum + pattern.allTrips, 0),
      };
    }),
  );
  const mains = drafts.flatMap(({ patterns }) =>
    directionsOf(patterns).patterns.flatMap((list) =>
      list.length > 0 ? [mainPattern(list).patternId] : [],
    ),
  );
  const shapes = await readShapes(db, version.id, mains);
  const colours = new Map<string, ColourRow>();
  for (const row of [...colourRows].reverse()) {
    const name = compact(row.line_name);
    if (row.operator_id !== null) colours.set(`o:${row.operator_id}:${name}`, row);
    if (row.delfi_agency_key !== null) colours.set(`a:${row.delfi_agency_key}:${name}`, row);
  }
  const ids = withIds(drafts);
  const lines = drafts.flatMap(
    (draft) =>
      lineOf(ids.get(draft) ?? draft.base, draft.patterns, {
        places,
        shapes,
        colours,
        serviceDate,
      }) ?? [],
  );
  return {
    version,
    serviceDate,
    places,
    lines,
    shapes,
    byId: new Map(lines.map((line) => [line.summary.id, line])),
    byRoute: new Map(
      lines.flatMap((line) => line.patterns.map((pattern) => [pattern.routeKey, line] as const)),
    ),
  };
}

/**
 * The line an id names: its own id, else (an id of another timetable version, or search's `operator:line`) the line of
 * that name and operator, the one that serves the id's stop first, then the one with the most trips.
 */
export function resolveLine(catalogue: LineCatalogue, id: string): CatalogueLine | null {
  const exact = catalogue.byId.get(id);
  if (exact) return exact;
  const search = /^([a-z0-9-]+):(.+)$/u.exec(id);
  const [name, operator, anchor] = search
    ? [slugOf(compact(search[2] ?? "")), search[1]]
    : id.split(".");
  if (!name || !operator) return null;
  const candidates = catalogue.lines.filter(
    ({ summary, patterns }) =>
      summary.id.split(".")[0] ===
        (isLongDistance(summary.category) ? name.replace(/^(?:ice|ic|ec)(?=\d+$)/u, "") : name) &&
      patterns.some((pattern) => (pattern.operatorId ?? "unknown") === operator),
  );
  const anchored = anchor
    ? candidates.filter(({ stops }) =>
        [...stops].some((stop) => slugOf(catalogue.places[stop]?.name ?? "") === anchor),
      )
    : [];
  const trips = (line: CatalogueLine) =>
    line.patterns.reduce((sum, pattern) => sum + pattern.allTrips, 0);
  return (
    (anchored.length > 0 ? anchored : candidates).toSorted((a, b) => trips(b) - trips(a))[0] ?? null
  );
}

/** The catalogues in memory, one per version and service day, each built once for all who ask. */
export class LineCatalogues {
  private readonly timetable: TimetableReader;
  private readonly days: DayTrips;
  private readonly memo: Memo<LineCatalogue>;
  private readonly background: Background;
  private readonly ready = new Map<string, LineCatalogue>();

  constructor(
    timetable: TimetableReader,
    days: DayTrips,
    background: Background,
    now: () => number = monotonicNow,
  ) {
    this.timetable = timetable;
    this.days = days;
    this.background = background;
    this.memo = new Memo(CATALOGUES_MAX, now);
  }

  async at(atMs: number): Promise<LineCatalogue> {
    const serviceDate = localDate(atMs);
    const version = await this.timetable.version(serviceDate);
    const key = `${version.id}:${serviceDate}`;
    const catalogue = await this.memo.get(key, CATALOGUE_TTL_MS, async () =>
      buildCatalogue(this.timetable.db, version, await this.days.of(serviceDate)),
    );
    this.ready.delete(key);
    this.ready.set(key, catalogue);
    for (const held of this.ready.keys()) {
      if (this.ready.size <= CATALOGUES_MAX) break;
      this.ready.delete(held);
    }
    return catalogue;
  }

  /** Has the catalogue of an instant built in the background, so the next board can name its lines. */
  prepare(atMs: number): void {
    const date = localDate(atMs);
    if (this.memo.holds((key) => key.endsWith(`:${date}`))) return;
    this.background.run(`line catalogue of ${date}`, () => this.at(atMs));
  }

  /** The line of a route from a catalogue already in memory; null without one. */
  lineIdOf(version: number, routeKey: string): string | null {
    for (const catalogue of this.ready.values()) {
      if (catalogue.version.id !== version) continue;
      return catalogue.byRoute.get(routeKey)?.summary.id ?? null;
    }
    return null;
  }
}
