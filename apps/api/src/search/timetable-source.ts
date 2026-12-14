import { type DB, timetableVersionOrder } from "@gerlines/db";
import { TRAIN_CATEGORIES } from "@gerlines/schema";
import { normalizeTrainNumber, tripInstanceId } from "@gerlines/schema/ids";
import { ownHighSpeedProduct } from "@gerlines/schema/products";
import { STATION_LINE_CHIPS, STATION_LONG_DISTANCE_CHIPS } from "@gerlines/schema/search";
import { addDays, serviceInstant, weekdayIndex } from "@gerlines/schema/service-day";
import { type Kysely, sql } from "kysely";
import { databaseSourceRows } from "../stats/source-catalog.ts";
import type {
  AliasLanguage,
  AliasSearchData,
  LineRecord,
  StationPlaceRecord,
  StationRecord,
  StopIdRecord,
  TimetableSearchData,
  TrainRecord,
  TripProduct,
  TripProductRecord,
  TripRunRecord,
} from "./records.ts";
import type { SearchSourceData } from "./sources.ts";
import { foldStationMembers, type StationMembers } from "./station-members.ts";
import { familyStopIds } from "./stop-ids.ts";

export const TIMETABLE_SOURCE = "delfi-gtfs";
const DAY_S = 86_400;
/**
 * The importer places a station without a stops.txt row at the mean of the platforms of the load;
 * a parent station row keeps its own position. Against the centroid of the platforms the
 * newest load saw: a database with one feed (2026-10-19) all 820 such places within this distance and
 * 55 of 3,625 parent rows, one with two feeds all 735 and 56 of 2,734.
 */
const SYNTHESISED_WITHIN_M = 0.05;
const LONG_DISTANCE = new Set(["hsr", "ld", "night"]);
const ALPHABETIC = /^\p{L}+$/u;
/**
 * A line name holds a digit: RE1, S 41, or the bare number DB long-distance lines carry (ICE 11 is
 * route `11`). A name of letters alone is a product such as IC or EC, not a line.
 */
const NAMED_LINE = /\d/u;
const LETTER = /[A-Za-z]/u;
const BARE_NUMBER = /^\d+$/u;
const SPACES = /\s+/gu;
const DIGITS = /(\d+)/u;
const CATEGORY_RANK: ReadonlyMap<string, number> = new Map(
  TRAIN_CATEGORIES.map((code, rank) => [code, rank]),
);
const longDistanceRank = (rank: number): boolean => LONG_DISTANCE.has(TRAIN_CATEGORIES[rank] ?? "");

export interface TimetableSearchSource {
  /** Starts no further query once `signal` is aborted. */
  load(serviceDate: string, signal?: AbortSignal): Promise<TimetableSearchData>;
  /** The timetable version that covers the day, to notice a version loaded after the index. */
  version?(serviceDate: string): Promise<string>;
  /** The aliases, regions and station places of a timetable version (WP-13.5). */
  aliases?(timetableVersion: string, signal?: AbortSignal): Promise<AliasSearchData>;
  /** What the sources block of an answer from this version names. */
  sources?(timetableVersion: string, signal?: AbortSignal): Promise<SearchSourceData>;
}

/**
 * One record per station from its rows of `area_place`: the town and regions of its own cell
 * (inside or nearest) and the towns of the cells within 250 m (near).
 */
export function stationPlacesOf(
  rows: readonly {
    stationId: string;
    relation: string;
    placeIds: readonly string[];
    tier: number | null;
  }[],
): StationPlaceRecord[] {
  const found = new Map<
    string,
    { placeIds: string[]; nearPlaceIds: string[]; tier: number | null }
  >();
  for (const { stationId, relation, placeIds, tier } of rows) {
    let held = found.get(stationId);
    if (held === undefined) {
      held = { placeIds: [], nearPlaceIds: [], tier };
      found.set(stationId, held);
    }
    (relation === "near" ? held.nearPlaceIds : held.placeIds).push(...placeIds);
  }
  return [...found].map(([stationId, { placeIds, nearPlaceIds, tier }]) => ({
    stationId,
    placeIds,
    ...(nearPlaceIds.length > 0 ? { nearPlaceIds } : {}),
    tier,
  }));
}

/** Postgres's `undefined_table` (42P01): a database older than the table it was asked for. */
export function isMissingTable(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: unknown }).code === "42P01"
  );
}

export class NoTimetableError extends Error {
  override readonly name = "NoTimetableError";
}

export interface TrainRow {
  readonly trip_key: string;
  readonly service_date: string;
  readonly short_name: string | null;
  readonly category_code: string;
  readonly is_foreign: boolean;
  readonly line: string | null;
  readonly product: string | null;
  readonly product_source: string | null;
  readonly operator_id: string | null;
  readonly operator_name: string | null;
  readonly first_departure_s: number;
  readonly last_arrival_s: number;
  readonly origin_id: string;
  readonly origin_name: string;
  readonly destination_id: string;
  readonly destination_name: string;
}

export interface StationRow {
  readonly stop_place_id: string;
  readonly name: string;
  readonly other_names: readonly string[] | null;
  readonly eva: number | null;
  readonly dhid: string | null;
  readonly stop_id: string | null;
  readonly lon: number;
  readonly lat: number;
  readonly trains: number;
  readonly lines: readonly StationLineRow[] | null;
  readonly in_newest_feed: boolean;
  readonly stop_id_seen_ms: number | null;
  readonly stop_id_is_row: boolean;
  readonly stop_id_synthesised: boolean;
}

/** One kind of trip that calls at a station: its route's name, its product with the product's source, its category. */
export interface StationLineRow {
  readonly line: string;
  readonly product: string | null;
  readonly source: string | null;
  readonly category: string;
  /** False when every call of these trips there lets nobody on or off (GTFS pickup and drop-off 1); absent is true. */
  readonly served?: boolean;
}

/** A station's line chips, the sources of the products they name, and how many lines the cap leaves out. */
export interface StationLines {
  readonly lines: string[];
  readonly sources: string[];
  readonly omitted: number;
}

export interface LineRow {
  readonly operator_id: string | null;
  readonly operator_name: string | null;
  readonly line: string;
  readonly product: string | null;
  readonly category_code: string;
  readonly trains: number;
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

function category(code: string): TrainRecord["category"] {
  return (TRAIN_CATEGORIES as readonly string[]).includes(code)
    ? (code as TrainRecord["category"])
    : "other";
}

function text(value: string | null): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

/** The card's naming rule (DESIGN.md train card rules) without the words a client adds to a bare number. */
export function trainTitle(fields: {
  readonly productName: string | null;
  readonly trainNumber: string | null;
  readonly line: string | null;
  readonly category: string;
}): string | null {
  const { productName, trainNumber, line } = fields;
  const productAndNumber =
    productName !== null && trainNumber !== null ? `${productName} ${trainNumber}` : null;
  if (LONG_DISTANCE.has(fields.category)) {
    const named = line !== null && BARE_NUMBER.test(line) ? (trainNumber ?? line) : line;
    return productAndNumber ?? named ?? trainNumber ?? productName;
  }
  return line ?? productAndNumber ?? productName ?? trainNumber;
}

function productOf(row: { product: string | null; line: string | null }): string | null {
  const product = text(row.product);
  if (product !== null) return product;
  const line = text(row.line);
  return line !== null && ALPHABETIC.test(line) ? line : null;
}

export function trainRecordOf(row: TrainRow): TrainRecord | null {
  const trainNumber = normalizeTrainNumber(row.short_name);
  const productName =
    productOf(row) ??
    ownHighSpeedProduct({
      operatorId: row.operator_id,
      category: row.category_code,
      trainNumber,
    });
  const rawLine = text(row.line);
  const line = rawLine !== null && rawLine !== productName ? rawLine : null;
  const categoryCode = category(row.category_code);
  const title = trainTitle({ productName, trainNumber, line, category: categoryCode });
  if (title === null) return null;
  const departureMs = serviceInstant(row.service_date, row.first_departure_s);
  return {
    id: tripInstanceId({
      serviceDate: row.service_date,
      operatorId: row.operator_id,
      trainNumber,
      originStopPlaceId: row.origin_id,
      originDeparture: departureMs,
    }),
    title,
    productName,
    trainNumber,
    line,
    category: categoryCode,
    foreign: row.is_foreign,
    operator: text(row.operator_name),
    origin: { stopPlaceId: row.origin_id, name: row.origin_name },
    destination: { stopPlaceId: row.destination_id, name: row.destination_name },
    departure: new Date(departureMs).toISOString(),
    arrival: new Date(serviceInstant(row.service_date, row.last_arrival_s)).toISOString(),
    serviceDate: row.service_date,
  };
}

/** One record per trip instance: a train filed twice keeps its smallest trip key (as the live engine). */
export function canonicalTrains(rows: readonly TrainRow[]): TrainRecord[] {
  const byId = new Map<string, { key: string; record: TrainRecord }>();
  for (const row of rows) {
    const record = trainRecordOf(row);
    if (record === null) continue;
    const held = byId.get(record.id);
    if (!held || row.trip_key < held.key) byId.set(record.id, { key: row.trip_key, record });
  }
  return [...byId.values()].map((entry) => entry.record);
}

/** A trip's product with its source: its `trip_product` row, else its route's name of letters alone (IC). */
function tripProductOf(row: TrainRow): TripProduct | null {
  const name = productOf(row);
  if (name === null) return null;
  return {
    name,
    sourceId:
      text(row.product) === null ? TIMETABLE_SOURCE : (row.product_source ?? TIMETABLE_SOURCE),
  };
}

/** One long-distance trip of a version with its `trip_product` row. */
export interface TripProductRow {
  readonly trip_key: string;
  readonly short_name: string | null;
  readonly product: string | null;
  readonly source_id: string;
  readonly first_departure_s: number;
}

/**
 * The products of a version's long-distance trips by trip key, with the train number and first departure to confirm
 * each by.
 */
export function tripProductRecordsOf(rows: readonly TripProductRow[]): TripProductRecord[] {
  return rows.flatMap((row) => {
    const name = text(row.product);
    return name === null
      ? []
      : [
          {
            tripKey: row.trip_key,
            trainNumber: normalizeTrainNumber(row.short_name),
            firstDepartureS: row.first_departure_s,
            product: { name, sourceId: row.source_id },
          },
        ];
  });
}

/** Each trip key of the day with the train record of its run and the trip's product, for journey legs. */
export function tripRunsOf(rows: readonly TrainRow[]): TripRunRecord[] {
  return rows.flatMap((row) => {
    const record = trainRecordOf(row);
    return record === null
      ? []
      : [
          {
            serviceDate: row.service_date,
            tripKey: row.trip_key,
            trainId: record.id,
            product: tripProductOf(row),
            firstDepartureS: row.first_departure_s,
          },
        ];
  });
}

export function lineRecordOf(row: LineRow): LineRecord | null {
  const line = text(row.line);
  if (line === null || !NAMED_LINE.test(line)) return null;
  return {
    id: `${row.operator_id ?? "unknown"}:${line}`,
    line,
    productName: text(row.product),
    category: category(row.category_code),
    operator: text(row.operator_name),
    trainsToday: row.trains,
    bbox: [row.west, row.south, row.east, row.north],
  };
}

interface Chip {
  readonly label: string;
  readonly source: string | null;
  /** Named from the trip's product and the line's number (IC 56), not as the route is written (IC56). */
  readonly byProduct: boolean;
}

/** The chip of a station's line, with the source of the product it names; null for a line that is no chip. */
function chipOf(row: StationLineRow): Chip | null {
  const line = text(row.line);
  if (line === null || (LONG_DISTANCE.has(row.category) && row.served === false)) return null;
  if (LETTER.test(line) && NAMED_LINE.test(line)) {
    return { label: line, source: null, byProduct: false };
  }
  const product = text(row.product);
  if (!BARE_NUMBER.test(line) || !LONG_DISTANCE.has(row.category) || product === null) return null;
  return { label: `${product} ${line}`, source: row.source, byProduct: true };
}

/** Whether `next` names a line better than `held`: by product and number first, else the form that sorts first. */
function namesBetter(next: Chip, held: Chip): boolean {
  if (next.byProduct !== held.byProduct) return next.byProduct;
  return next.label < held.label;
}

/** Names compared with their numbers as numbers: RE2 before RE13, ICE 6 before ICE 10. */
function compareNames(a: string, b: string): number {
  const left = a.split(DIGITS);
  const right = b.split(DIGITS);
  for (let at = 0; at < Math.min(left.length, right.length); at += 1) {
    const x = left[at] ?? "";
    const y = right[at] ?? "";
    if (x === y) continue;
    if (at % 2 === 1) return Number(x) - Number(y) || (x < y ? -1 : 1);
    return x < y ? -1 : 1;
  }
  return left.length - right.length;
}

/**
 * A station's line chips, at most STATION_LINE_CHIPS, of them at most STATION_LONG_DISTANCE_CHIPS long-distance ones
 * (high speed, long distance, night) and the other places for the regional and S-Bahn lines, so a hub reads as both;
 * places the other lines leave empty go back to long distance, so no place stays empty while a line is cut;
 * `omitted` counts the lines the cap leaves out. A chip is a line named with letters and a digit as written (RE1, S 41, 43N),
 * a long-distance line DELFI files by its bare number with the product of its trips (ICE 41; a line run as two
 * products gives two chips), no chip for a bare number without a product or a name of letters alone (IC, FEX), and
 * no long-distance chip for a line whose trains only pass the station, letting nobody on or off. One line written
 * with and without a space is one chip (DELFI names line 56 IC56 for some trips and 56 for others): it reads by
 * product and number (IC 56) when a trip names it so, else as the form that sorts first, and keeps its first
 * category and every product source. Chips are ordered by category, long distance first, then by name with numbers
 * in numeric order; each part of the cap keeps the first of its chips in that order. `sources` are the sources of the
 * products of the chips kept.
 */
export function stationLinesOf(rows: readonly StationLineRow[] | null): StationLines {
  const chips = new Map<string, { chip: Chip; rank: number; sources: Set<string> }>();
  for (const row of rows ?? []) {
    const chip = chipOf(row);
    if (chip === null) continue;
    const rank = CATEGORY_RANK.get(row.category) ?? CATEGORY_RANK.size;
    const key = chip.label.replace(SPACES, "");
    const held = chips.get(key) ?? { chip, rank, sources: new Set<string>() };
    held.rank = Math.min(held.rank, rank);
    if (namesBetter(chip, held.chip)) held.chip = chip;
    if (chip.source !== null) held.sources.add(chip.source);
    chips.set(key, held);
  }
  const ordered = [...chips.values()].sort(
    (x, y) => x.rank - y.rank || compareNames(x.chip.label, y.chip.label),
  );
  const allLongDistance = ordered.filter(({ rank }) => longDistanceRank(rank));
  const allOthers = ordered.filter(({ rank }) => !longDistanceRank(rank));
  const longDistanceCap = Math.max(
    STATION_LONG_DISTANCE_CHIPS,
    STATION_LINE_CHIPS - allOthers.length,
  );
  const longDistance = allLongDistance.slice(0, longDistanceCap);
  const others = allOthers.slice(0, STATION_LINE_CHIPS - longDistance.length);
  const kept = [...longDistance, ...others];
  return {
    lines: kept.map(({ chip }) => chip.label),
    sources: [...new Set(kept.flatMap(({ sources }) => [...sources]))].sort(),
    omitted: ordered.length - kept.length,
  };
}

function stationRecordOf(row: StationRow, stopId: string | null): StationRecord {
  const { lines, sources, omitted } = stationLinesOf(row.lines);
  return {
    id: row.stop_place_id,
    name: row.name,
    otherNames: row.other_names ?? [],
    lon: row.lon,
    lat: row.lat,
    eva: row.eva,
    dhid: row.dhid,
    stopId,
    lines,
    linesOmitted: omitted,
    ...(sources.length > 0 ? { lineSources: sources } : {}),
    trainsToday: row.trains,
  };
}

/**
 * The station records, each with the stop id the router knows best among its station's places; `stopIdRows` adds
 * places left out of `rows` whose stop ids still count.
 */
export function stationRecordsOf(
  rows: readonly StationRow[],
  stopIdRows: readonly StationRow[] = rows,
): StationRecord[] {
  const kept = new Map(rows.map((row) => [row.stop_place_id, row]));
  const chosen = familyStopIds(
    stopIdRows.map((row) => ({
      row,
      id: row.stop_place_id,
      name: row.name,
      eva: row.eva,
      dhid: row.dhid,
      lon: row.lon,
      lat: row.lat,
      stopId: row.stop_id,
      inNewestFeed: row.in_newest_feed,
      stopIdSeenMs: row.stop_id_seen_ms,
      stopIdIsRow: row.stop_id_is_row,
      stopIdSynthesised: row.stop_id_synthesised,
      trainsToday: row.trains,
    })),
  );
  return chosen.flatMap((station) => {
    const row = kept.get(station.id);
    return row === undefined ? [] : [stationRecordOf(row, station.stopId)];
  });
}

/**
 * Reads what search needs for one service day from the timetable tables (WP-2.1): the newest
 * loaded DELFI version published by that day, its stop places with display names and the
 * stop id journeys take (the DHID, else the newest feed id of the station; the best known
 * router stop among the places of one station), the DELFI stop
 * ids that belong to them, the trips of the day and of the evening before that run past
 * midnight, and their lines.
 */
export class DatabaseSearchSource implements TimetableSearchSource {
  private readonly db: Kysely<DB>;

  constructor(db: Kysely<DB>) {
    this.db = db;
  }

  async load(serviceDate: string, signal?: AbortSignal): Promise<TimetableSearchData> {
    signal?.throwIfAborted();
    const version = await this.versionId(serviceDate);
    signal?.throwIfAborted();
    const previous = addDays(serviceDate, -1);
    const [places, members, today, evening, lines, stopIds, products] = await Promise.all([
      this.stations(version, serviceDate),
      this.stationMembers(version),
      this.trains(version, serviceDate, 0),
      this.trains(version, previous, DAY_S),
      this.lines(version, serviceDate),
      this.stopIds(version),
      this.tripProducts(version),
    ]);
    const stations = foldStationMembers(places, members);
    return {
      serviceDate,
      timetableVersion: String(version),
      stations: stationRecordsOf(stations.rows, stations.stopIdRows),
      sameStations: stations.sameAs,
      trains: canonicalTrains([...evening, ...today]),
      tripRuns: tripRunsOf([...evening, ...today]),
      tripProducts: tripProductRecordsOf(products),
      lines: lines.flatMap((row) => lineRecordOf(row) ?? []),
      stopIds,
    };
  }

  /** Stations of several stop places; none on a database older than `station_tier`. */
  private async stationMembers(version: number): Promise<StationMembers[]> {
    try {
      const rows = await sql<StationMembers>`
        SELECT station_id::text AS "stationId", member_ids::text[] AS "memberIds" FROM station_tier
         WHERE feed_version_id = ${version} AND cardinality(member_ids) > 1
         ORDER BY station_id`.execute(this.db);
      return rows.rows;
    } catch (error) {
      if (isMissingTable(error)) return [];
      throw error;
    }
  }

  /**
   * The `trip_product` rows of the version's long-distance trips, whose lines DELFI files by number, on every day of
   * the version: a journey leg of a day the index does not hold names its product from them.
   */
  private async tripProducts(version: number): Promise<TripProductRow[]> {
    const rows = await sql<TripProductRow>`
      SELECT t.trip_key, t.short_name, tp.product, tp.source_id, t.first_departure_s
        FROM trip t
        JOIN trip_product tp ON tp.feed_version_id = t.feed_version_id AND tp.trip_key = t.trip_key
       WHERE t.feed_version_id = ${version} AND t.category_code IN ('hsr', 'ld', 'night')`.execute(
      this.db,
    );
    return rows.rows;
  }

  async version(serviceDate: string): Promise<string> {
    return String(await this.versionId(serviceDate));
  }

  /**
   * The kept aliases of `place_alias` (a region's German name among them, unless it names another
   * place), and for each stop place of the version with a municipality warn cell (`area_place`
   * inside or nearest) its town by the cell's municipality key, the regions holding it and its
   * tier (`station_tier`).
   */
  async aliases(timetableVersion: string, signal?: AbortSignal): Promise<AliasSearchData> {
    signal?.throwIfAborted();
    const version = Number(timetableVersion);
    const [aliases, stationPlaces] = await Promise.all([
      sql<{ name: string; language: AliasLanguage; placeId: string }>`
        SELECT alias AS name, language,
               CASE target_kind WHEN 'town' THEN 'town:' WHEN 'land' THEN 'land:' ELSE 'region:' END
                 || target_id AS "placeId"
          FROM place_alias
         WHERE status = 'kept'
         ORDER BY target_kind, target_id, alias_rank, alias_folded, language`.execute(this.db),
      sql<{ stationId: string; relation: string; placeIds: string[]; tier: number | null }>`
        SELECT ap.stop_place_id::text AS "stationId", ap.relation,
               CASE WHEN ap.relation = 'near' THEN ARRAY['town:' || a.ags]
               ELSE array_prepend('town:' || a.ags, coalesce((
                 SELECT array_agg('region:' || r.region_id ORDER BY r.region_id) FROM place_region r
                  WHERE a.county_id = ANY (r.county_ids) OR a.ags = ANY (r.municipality_ags)),
                 '{}'::text[])) END AS "placeIds",
               t.tier
          FROM area_place ap
          JOIN area a ON a.area_kind = ap.area_kind AND a.area_id = ap.area_id
          LEFT JOIN (
            SELECT unnest(member_ids) AS stop_place_id, tier FROM station_tier
             WHERE feed_version_id = ${version}) t ON t.stop_place_id = ap.stop_place_id
         WHERE ap.feed_version_id = ${version} AND ap.area_kind = 'municipality'
           AND a.ags IS NOT NULL
         ORDER BY 1, 2 DESC, 3`.execute(this.db),
    ]);
    return {
      aliases: aliases.rows,
      stationPlaces: stationPlacesOf(stationPlaces.rows),
    };
  }

  /**
   * The `source` table, the version's own source and feed version, the source of every display name, and the
   * sources of the kept aliases with their newest release day (none on a database without the alias table).
   */
  async sources(timetableVersion: string, signal?: AbortSignal): Promise<SearchSourceData> {
    signal?.throwIfAborted();
    const version = Number(timetableVersion);
    const [rows, timetable, names, aliases] = await Promise.all([
      databaseSourceRows(this.db)(),
      sql<{ sourceId: string; version: string }>`
        SELECT source_id AS "sourceId", coalesce(feed_version, published_on::text) AS version
          FROM feed_version WHERE feed_version_id = ${version}`.execute(this.db),
      sql<{ id: string; sourceId: string }>`
        SELECT stop_place_id::text AS id, source_id AS "sourceId" FROM stop_place_display_name`.execute(
        this.db,
      ),
      sql<{ id: string; version: string | null }>`
        SELECT source_id AS id, max(release_date)::text AS version FROM place_alias
         WHERE status = 'kept' GROUP BY source_id ORDER BY source_id`
        .execute(this.db)
        .then((result) => result.rows)
        .catch((error: unknown) => {
          if (isMissingTable(error)) return [];
          throw error;
        }),
    ]);
    return {
      rows: new Map(rows.map((row) => [row.id, row])),
      timetable: timetable.rows[0] ?? null,
      nameSources: new Map(names.rows.map((row) => [row.id, row.sourceId])),
      aliasSources: aliases,
    };
  }

  private async versionId(serviceDate: string): Promise<number> {
    const rows = await sql<{ feed_version_id: number }>`
      SELECT feed_version_id FROM feed_version
       WHERE source_id = ${TIMETABLE_SOURCE} AND status = 'loaded'
         AND published_on <= ${serviceDate}::date
         AND (valid_to IS NULL OR valid_to >= ${serviceDate}::date)
       ORDER BY ${timetableVersionOrder(serviceDate)}
       LIMIT 1`.execute(this.db);
    const id = rows.rows[0]?.feed_version_id;
    if (id === undefined) throw new NoTimetableError(`no loaded timetable covers ${serviceDate}`);
    return id;
  }

  private active(version: number, serviceDate: string) {
    return sql`
      SELECT t.trip_key FROM trip t
        JOIN service_calendar c USING (feed_version_id, service_key)
        LEFT JOIN service_calendar_date x
          ON x.feed_version_id = t.feed_version_id AND x.service_key = t.service_key
         AND x.service_date = ${serviceDate}::date
       WHERE t.feed_version_id = ${version}
         AND coalesce(
               x.exception_type = 1,
               c.start_date <= ${serviceDate}::date AND c.end_date >= ${serviceDate}::date
                 AND (c.weekdays >> ${weekdayIndex(serviceDate)}) & 1 = 1,
               false)`;
  }

  private async trains(version: number, serviceDate: string, endsAfterS: number) {
    const rows = await sql<TrainRow>`
      WITH active AS (${this.active(version, serviceDate)})
      SELECT t.trip_key, ${serviceDate}::text AS service_date, t.short_name, t.category_code,
             t.is_foreign, r.short_name AS line, tp.product, tp.source_id AS product_source, r.operator_id,
             coalesce(o.brand_name, o.name) AS operator_name,
             t.first_departure_s, t.last_arrival_s,
             op.stop_place_id::text AS origin_id, coalesce(odn.name, opl.name) AS origin_name,
             dp.stop_place_id::text AS destination_id, coalesce(ddn.name, dpl.name) AS destination_name
        FROM active a
        JOIN trip t ON t.feed_version_id = ${version} AND t.trip_key = a.trip_key
        JOIN route r ON r.feed_version_id = t.feed_version_id AND r.route_key = t.route_key
        JOIN trip_pattern p
          ON p.feed_version_id = t.feed_version_id AND p.trip_pattern_id = t.trip_pattern_id
        JOIN trip_pattern_stop os ON os.feed_version_id = t.feed_version_id
         AND os.trip_pattern_id = t.trip_pattern_id AND os.stop_index = 0
        JOIN stop_point op ON op.stop_point_id = os.stop_point_id
        JOIN stop_place opl ON opl.stop_place_id = op.stop_place_id
        LEFT JOIN stop_place_display_name odn ON odn.stop_place_id = op.stop_place_id
        JOIN trip_pattern_stop ds ON ds.feed_version_id = t.feed_version_id
         AND ds.trip_pattern_id = t.trip_pattern_id AND ds.stop_index = p.stop_count - 1
        JOIN stop_point dp ON dp.stop_point_id = ds.stop_point_id
        JOIN stop_place dpl ON dpl.stop_place_id = dp.stop_place_id
        LEFT JOIN stop_place_display_name ddn ON ddn.stop_place_id = dp.stop_place_id
        LEFT JOIN trip_product tp ON tp.feed_version_id = t.feed_version_id AND tp.trip_key = t.trip_key
        LEFT JOIN operator o ON o.operator_id = r.operator_id
       WHERE t.last_arrival_s > ${endsAfterS}`.execute(this.db);
    return rows.rows;
  }

  private async stations(version: number, serviceDate: string) {
    const rows = await sql<StationRow>`
      WITH active AS (${this.active(version, serviceDate)}),
      calls AS (
        SELECT sp.stop_place_id, count(DISTINCT t.trip_key)::int AS trains
          FROM active a
          JOIN trip t ON t.feed_version_id = ${version} AND t.trip_key = a.trip_key
          JOIN trip_pattern_stop tps
            ON tps.feed_version_id = t.feed_version_id AND tps.trip_pattern_id = t.trip_pattern_id
          JOIN stop_point sp ON sp.stop_point_id = tps.stop_point_id
         GROUP BY sp.stop_place_id
      ),
      kinds AS (
        SELECT DISTINCT t.trip_pattern_id, r.short_name AS line, tp.product, tp.source_id AS source,
               t.category_code AS category
          FROM active a
          JOIN trip t ON t.feed_version_id = ${version} AND t.trip_key = a.trip_key
          JOIN route r ON r.feed_version_id = t.feed_version_id AND r.route_key = t.route_key
          LEFT JOIN trip_product tp
            ON tp.feed_version_id = t.feed_version_id AND tp.trip_key = t.trip_key
         WHERE r.short_name ~ '\\d'
      ),
      passing AS (
        SELECT t.trip_pattern_id, st.stop_index, r.short_name AS line, tp.product, tp.source_id AS source,
               t.category_code AS category
          FROM active a
          JOIN trip t ON t.feed_version_id = ${version} AND t.trip_key = a.trip_key
          JOIN route r ON r.feed_version_id = t.feed_version_id AND r.route_key = t.route_key
          LEFT JOIN trip_product tp
            ON tp.feed_version_id = t.feed_version_id AND tp.trip_key = t.trip_key
          JOIN stop_time st ON st.feed_version_id = t.feed_version_id AND st.trip_key = t.trip_key
         WHERE r.short_name ~ '\\d' AND t.category_code IN ('hsr', 'ld', 'night')
         GROUP BY 1, 2, 3, 4, 5, 6
        HAVING bool_and(st.pickup_type = 1 AND st.drop_off_type = 1)
      ),
      station_lines AS (
        SELECT stop_place_id,
               jsonb_agg(jsonb_build_object('line', line, 'product', product, 'source', source,
                                            'category', category, 'served', served)) AS lines
          FROM (SELECT sp.stop_place_id, k.line, k.product, k.source, k.category,
                       bool_or(p.trip_pattern_id IS NULL) AS served
                  FROM kinds k
                  JOIN trip_pattern_stop tps
                    ON tps.feed_version_id = ${version} AND tps.trip_pattern_id = k.trip_pattern_id
                  JOIN stop_point sp ON sp.stop_point_id = tps.stop_point_id
                  LEFT JOIN passing p
                    ON p.trip_pattern_id = k.trip_pattern_id AND p.stop_index = tps.stop_index
                   AND p.line = k.line AND p.category = k.category
                   AND p.product IS NOT DISTINCT FROM k.product AND p.source IS NOT DISTINCT FROM k.source
                 GROUP BY 1, 2, 3, 4, 5) d
         GROUP BY stop_place_id
      ),
      served AS (
        SELECT DISTINCT sp.stop_place_id
          FROM trip_pattern_stop tps JOIN stop_point sp ON sp.stop_point_id = tps.stop_point_id
         WHERE tps.feed_version_id = ${version}
      ),
      newest AS (
        SELECT feed_version_id FROM feed_version
         WHERE source_id = ${TIMETABLE_SOURCE} AND status = 'loaded'
         ORDER BY published_on DESC, feed_version_id DESC
         LIMIT 1
      ),
      served_newest AS (
        SELECT DISTINCT sp.stop_place_id
          FROM newest n
          JOIN trip_pattern_stop tps ON tps.feed_version_id = n.feed_version_id
          JOIN stop_point sp ON sp.stop_point_id = tps.stop_point_id
         WHERE n.feed_version_id <> ${version}
      ),
      station AS (
      SELECT p.stop_place_id::text AS stop_place_id, coalesce(d.name, p.name) AS name,
             (SELECT array_agg(n.name ORDER BY n.name) FROM stop_place_search_name n
               WHERE n.stop_place_id = p.stop_place_id) AS other_names, p.eva, p.dhid,
             coalesce(p.dhid, (
               SELECT m.source_key FROM id_map m
                WHERE m.source_id = ${TIMETABLE_SOURCE} AND m.entity = 'stop_place'
                  AND m.canonical_id = p.stop_place_id
                ORDER BY m.last_seen_at DESC, m.source_key ~ '^[a-z]{2}:[0-9]{5}:' DESC, m.source_key
                LIMIT 1)) AS stop_id,
             ST_X(p.geom) AS lon, ST_Y(p.geom) AS lat, coalesce(c.trains, 0) AS trains, l.lines
        FROM served s
        JOIN stop_place p ON p.stop_place_id = s.stop_place_id
        LEFT JOIN stop_place_display_name d ON d.stop_place_id = p.stop_place_id
        LEFT JOIN calls c ON c.stop_place_id = p.stop_place_id
        LEFT JOIN station_lines l ON l.stop_place_id = p.stop_place_id
       WHERE p.geom IS NOT NULL
      )
      SELECT s.*,
             (SELECT feed_version_id FROM newest) = ${version}
               OR s.stop_place_id::uuid IN (SELECT stop_place_id FROM served_newest) AS in_newest_feed,
             (SELECT (extract(epoch FROM max(m.last_seen_at)) * 1000)::float8 FROM id_map m
               WHERE m.source_id = ${TIMETABLE_SOURCE} AND m.entity IN ('stop_place', 'stop_point')
                 AND m.source_key = s.stop_id) AS stop_id_seen_ms,
             EXISTS (SELECT 1 FROM id_map m
                      WHERE m.source_id = ${TIMETABLE_SOURCE} AND m.entity = 'stop_point'
                        AND m.source_key = s.stop_id) AS stop_id_is_row,
             NOT EXISTS (SELECT 1 FROM id_map m
                          WHERE m.source_id = ${TIMETABLE_SOURCE} AND m.entity = 'stop_point'
                            AND m.source_key = s.stop_id)
               AND coalesce((
                 SELECT ST_Distance(ST_SetSRID(ST_MakePoint(s.lon, s.lat), 4326)::geography,
                                    ST_Centroid(ST_Collect(sp.geom))::geography) < ${SYNTHESISED_WITHIN_M}
                   FROM (SELECT sp.geom, k.last_seen_at, max(k.last_seen_at) OVER () AS newest
                           FROM stop_point sp
                           JOIN id_map k ON k.source_id = ${TIMETABLE_SOURCE} AND k.entity = 'stop_point'
                            AND k.canonical_id = sp.stop_point_id
                          WHERE sp.stop_place_id = s.stop_place_id::uuid AND sp.geom IS NOT NULL) sp
                  WHERE sp.last_seen_at = sp.newest), false)
               AS stop_id_synthesised
        FROM station s`.execute(this.db);
    return rows.rows;
  }

  /**
   * Every DELFI stop id with its station; a stop point id (a stops.txt row) also with when a load
   * last saw it and the trip patterns that stop there in the version, to pick the row a router
   * holds.
   */
  private async stopIds(version: number): Promise<StopIdRecord[]> {
    const rows = await sql<StopIdRecord>`
      WITH patterns AS (
        SELECT stop_point_id, count(*)::int AS patterns FROM trip_pattern_stop
         WHERE feed_version_id = ${version}
         GROUP BY stop_point_id
      )
      SELECT m.source_key AS "stopId", coalesce(sp.stop_place_id, m.canonical_id)::text AS "stationId",
             sp.stop_point_id IS NOT NULL AS "stopPoint",
             (extract(epoch FROM m.last_seen_at) * 1000)::float8 AS "seenMs",
             coalesce(c.patterns, 0) AS patterns
        FROM id_map m
        LEFT JOIN stop_point sp ON m.entity = 'stop_point' AND sp.stop_point_id = m.canonical_id
        LEFT JOIN patterns c ON c.stop_point_id = sp.stop_point_id
       WHERE m.source_id = ${TIMETABLE_SOURCE}
         AND (m.entity = 'stop_place' OR sp.stop_point_id IS NOT NULL)`.execute(this.db);
    return rows.rows;
  }

  private async lines(version: number, serviceDate: string) {
    const rows = await sql<LineRow>`
      WITH active AS (${this.active(version, serviceDate)})
      SELECT r.operator_id, coalesce(o.brand_name, o.name) AS operator_name, r.short_name AS line,
             mode() WITHIN GROUP (ORDER BY tp.product) AS product,
             mode() WITHIN GROUP (ORDER BY t.category_code) AS category_code,
             count(DISTINCT t.trip_key)::int AS trains,
             min(ST_X(pl.geom)) AS west, min(ST_Y(pl.geom)) AS south,
             max(ST_X(pl.geom)) AS east, max(ST_Y(pl.geom)) AS north
        FROM active a
        JOIN trip t ON t.feed_version_id = ${version} AND t.trip_key = a.trip_key
        JOIN route r ON r.feed_version_id = t.feed_version_id AND r.route_key = t.route_key
        LEFT JOIN trip_product tp ON tp.feed_version_id = t.feed_version_id AND tp.trip_key = t.trip_key
        LEFT JOIN operator o ON o.operator_id = r.operator_id
        JOIN trip_pattern_stop tps
          ON tps.feed_version_id = t.feed_version_id AND tps.trip_pattern_id = t.trip_pattern_id
        JOIN stop_point sp ON sp.stop_point_id = tps.stop_point_id
        JOIN stop_place pl ON pl.stop_place_id = sp.stop_place_id
       WHERE r.short_name IS NOT NULL AND pl.geom IS NOT NULL
       GROUP BY r.operator_id, o.brand_name, o.name, r.short_name`.execute(this.db);
    return rows.rows;
  }
}
