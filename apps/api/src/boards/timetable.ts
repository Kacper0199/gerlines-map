import { type DB, timetableVersionOrder } from "@gerlines/db";
import { addDays, localDate, serviceInstant, weekdayIndex } from "@gerlines/schema/service-day";
import { type Kysely, sql } from "kysely";
import { monotonicNow } from "../monotonic.ts";
import {
  isMissingTable,
  NoTimetableError,
  TIMETABLE_SOURCE,
  trainRecordOf,
} from "../search/timetable-source.ts";
import { readNetwork, type TimetableNetwork } from "./network.ts";

/** The timetable version that covers a service day, as search picks it. */
export interface TimetableVersion {
  readonly id: number;
  readonly label: string;
}

/** A station with every stop place whose calls belong on its board (a hub's S-Bahn level among them). */
export interface StationFamily {
  readonly id: string;
  readonly name: string;
  readonly eva: number | null;
  /** The station's EVA numbers: notices are recorded per number. */
  readonly evas: readonly number[];
  readonly stopPlaceIds: readonly string[];
}

/** One planned call of a trip instance at a station. */
export interface PlannedCall {
  readonly tripInstanceId: string;
  readonly serviceDate: string;
  readonly version: number;
  readonly patternId: string;
  readonly routeKey: string;
  readonly tripKey: string;
  readonly stopIndex: number;
  readonly stopCount: number;
  readonly stopPlaceId: string;
  readonly platform: string | null;
  readonly dhid: string | null;
  /** Epoch milliseconds. */
  readonly arrival: number | null;
  readonly departure: number | null;
  readonly boarding: boolean;
  readonly alighting: boolean;
  /** Set for a train a feed added to the timetable. */
  readonly added?: { readonly knownAt: number };
  /** The whole run as planned, first departure to last arrival. */
  readonly run?: { readonly departure: number; readonly arrival: number };
  readonly train: TrainFacts;
}

export interface TrainFacts {
  readonly title: string;
  readonly productName: string | null;
  readonly line: string | null;
  readonly trainNumber: string | null;
  readonly category: NonNullable<ReturnType<typeof trainRecordOf>>["category"];
  readonly foreign: boolean;
  readonly operator: { readonly id: string; readonly name: string } | null;
}

export interface PatternStop {
  readonly stopIndex: number;
  readonly stopPlaceId: string;
  readonly name: string;
}

interface CallRow {
  trip_key: string;
  trip_pattern_id: string;
  route_key: string;
  stop_index: number;
  stop_count: number;
  stop_place_id: string;
  platform_code: string | null;
  dhid: string | null;
  arrival_s: number | null;
  departure_s: number | null;
  pickup_type: number;
  drop_off_type: number;
  short_name: string | null;
  category_code: string;
  is_foreign: boolean;
  line: string | null;
  product: string | null;
  operator_id: string | null;
  operator_name: string | null;
  first_departure_s: number;
  last_arrival_s: number;
  origin_id: string;
}

const VERSION_TTL_MS = 10 * 60_000;
const FAMILY_TTL_MS = 60 * 60_000;
/** Names, operators and tiers may be corrected under the same version. */
const NETWORK_TTL_MS = 6 * 60 * 60_000;
const NETWORKS_MAX = 2;
const FAMILIES_MAX = 2_000;

/** GTFS seconds of a service day run to about 30 h; a call is looked for on the days that can hold it. */
const LONGEST_RUN_DAYS = 2;

interface Held<T> {
  readonly until: number;
  readonly value: Promise<T>;
}

/** One value per key for a while, shared by concurrent readers; a failed read is dropped, the oldest goes first. */
export class Memo<T> {
  private readonly entries = new Map<string, Held<T>>();
  private readonly max: number;
  private readonly now: () => number;

  constructor(max: number, now: () => number = monotonicNow) {
    this.max = max;
    this.now = now;
  }

  get(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const held = this.entries.get(key);
    if (held && held.until > this.now()) return held.value;
    this.entries.delete(key);
    const value = load();
    this.entries.set(key, { until: this.now() + ttlMs, value });
    value.catch(() => {
      if (this.entries.get(key)?.value === value) this.entries.delete(key);
    });
    while (this.entries.size > this.max) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    return value;
  }

  /** Reads `key` again whatever is held, and holds the new value in place of the old one. */
  reload(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    this.entries.delete(key);
    return this.get(key, ttlMs, load);
  }

  /** Whether a value for a key `test` accepts is held or being read. */
  holds(test: (key: string) => boolean): boolean {
    const now = this.now();
    return [...this.entries].some(([key, { until }]) => until > now && test(key));
  }
}

/** The service days whose trips can call between two instants, oldest first. */
export function serviceDaysOf(fromMs: number, toMs: number): string[] {
  const last = localDate(toMs);
  const days: string[] = [];
  for (
    let day = addDays(localDate(fromMs), 1 - LONGEST_RUN_DAYS);
    day <= last;
    day = addDays(day, 1)
  ) {
    days.push(day);
  }
  return days;
}

/** The SQL test that the trip `t` runs on `date`, with `service_calendar c` and `service_calendar_date x` joined. */
export function runsOn(date: string) {
  return sql`coalesce(x.exception_type = 1,
    c.start_date <= ${date}::date AND c.end_date >= ${date}::date
      AND (c.weekdays >> ${sql.lit(weekdayIndex(date))}) & 1 = 1, false)`;
}

function callOf(row: CallRow, version: number, date: string): PlannedCall | null {
  const record = trainRecordOf({
    ...row,
    service_date: date,
    product_source: null,
    origin_name: "-",
    destination_id: row.origin_id,
    destination_name: "-",
  });
  if (record === null) return null;
  const at = (seconds: number | null) => (seconds === null ? null : serviceInstant(date, seconds));
  return {
    tripInstanceId: record.id,
    serviceDate: date,
    version,
    patternId: row.trip_pattern_id,
    routeKey: row.route_key,
    tripKey: row.trip_key,
    stopIndex: row.stop_index,
    stopCount: row.stop_count,
    stopPlaceId: row.stop_place_id,
    platform: row.platform_code,
    dhid: row.dhid,
    arrival: row.stop_index === 0 ? null : at(row.arrival_s ?? row.departure_s),
    departure: row.stop_index === row.stop_count - 1 ? null : at(row.departure_s ?? row.arrival_s),
    boarding: row.pickup_type !== 1,
    alighting: row.drop_off_type !== 1,
    run: {
      departure: serviceInstant(date, row.first_departure_s),
      arrival: serviceInstant(date, row.last_arrival_s),
    },
    train: {
      title: record.title,
      productName: record.productName,
      line: record.line,
      trainNumber: record.trainNumber,
      category: record.category,
      foreign: record.foreign,
      operator:
        row.operator_id !== null && record.operator !== null
          ? { id: row.operator_id, name: record.operator }
          : null,
    },
  };
}

/** The ways a feed may write a train number: plain, or with zeros before it up to six digits. */
export function writtenNumbers(numbers: readonly string[]): string[] {
  const written = numbers.flatMap((number) =>
    [0, 4, 5, 6].map((length) => number.padStart(length, "0")),
  );
  return [...new Set(written)];
}

/** The calls of one trip per trip instance: a train the timetable files twice keeps its smallest trip key. */
export function canonicalCalls(calls: readonly PlannedCall[]): PlannedCall[] {
  const keys = new Map<string, string>();
  for (const { tripInstanceId, tripKey } of calls) {
    const held = keys.get(tripInstanceId);
    if (held === undefined || tripKey < held) keys.set(tripInstanceId, tripKey);
  }
  const kept = new Map<string, PlannedCall>();
  for (const call of calls) {
    if (keys.get(call.tripInstanceId) !== call.tripKey) continue;
    const key = `${call.tripInstanceId}:${call.stopIndex}`;
    if (!kept.has(key)) kept.set(key, call);
  }
  return [...kept.values()];
}

/** Reads of the timetable tables behind the boards, the lines and the pickers. */
export class TimetableReader {
  readonly db: Kysely<DB>;
  private readonly versions: Memo<TimetableVersion>;
  private readonly families: Memo<StationFamily | null>;
  private readonly networks: Memo<TimetableNetwork>;

  constructor(db: Kysely<DB>, now: () => number = monotonicNow) {
    this.db = db;
    this.versions = new Memo(64, now);
    this.families = new Memo(FAMILIES_MAX, now);
    this.networks = new Memo(NETWORKS_MAX, now);
  }

  version(date: string): Promise<TimetableVersion> {
    return this.versions.get(date, VERSION_TTL_MS, async () => {
      const result = await sql<{ id: number; label: string }>`
        SELECT feed_version_id AS id, coalesce(feed_version, published_on::text) AS label
          FROM feed_version
         WHERE source_id = ${TIMETABLE_SOURCE} AND status = 'loaded'
           AND published_on <= ${date}::date AND (valid_to IS NULL OR valid_to >= ${date}::date)
         ORDER BY ${timetableVersionOrder(date)} LIMIT 1`.execute(this.db);
      const found = result.rows[0];
      if (!found) throw new NoTimetableError(`no loaded timetable covers ${date}`);
      return found;
    });
  }

  /**
   * The station of a stop place: the members `station_tier` gives it, else (no tiers for the version) the stop places
   * with its EVA number; null for an unknown id.
   */
  family(version: number, stopPlaceId: string): Promise<StationFamily | null> {
    return this.families.get(`${version}:${stopPlaceId}`, FAMILY_TTL_MS, async () => {
      const members = await this.tierMembers(version, stopPlaceId);
      const result = await sql<{ id: string; name: string; eva: number | null }>`
        SELECT p.stop_place_id::text AS id, coalesce(d.name, p.name) AS name, p.eva
          FROM stop_place p
          LEFT JOIN stop_place_display_name d ON d.stop_place_id = p.stop_place_id
         WHERE p.stop_place_id = ANY(${[stopPlaceId, ...members]}::uuid[])
            OR (${members.length === 0} AND p.eva = (
                 SELECT o.eva FROM stop_place o WHERE o.stop_place_id = ${stopPlaceId}::uuid))`.execute(
        this.db,
      );
      const own = result.rows.find((row) => row.id === stopPlaceId);
      if (!own) return null;
      const others = result.rows
        .filter((row) => row !== own)
        .sort((a, b) => (a.id < b.id ? -1 : 1));
      const evas = [own, ...others].flatMap((row) => (row.eva === null ? [] : [row.eva]));
      return {
        id: own.id,
        name: own.name,
        eva: own.eva ?? evas[0] ?? null,
        evas: [...new Set(evas)],
        stopPlaceIds: [own.id, ...others.map((row) => row.id)],
      };
    });
  }

  private async tierMembers(version: number, stopPlaceId: string): Promise<readonly string[]> {
    try {
      const result = await sql<{ members: string[] }>`
        SELECT member_ids::text[] AS members FROM station_tier
         WHERE feed_version_id = ${version} AND member_ids @> ARRAY[${stopPlaceId}::uuid] LIMIT 1`.execute(
        this.db,
      );
      return result.rows[0]?.members ?? [];
    } catch (error) {
      if (isMissingTable(error)) return [];
      throw error;
    }
  }

  /** The planned calls at the stop places whose departure (arrival at a last stop) lies in `[fromMs, toMs)`. */
  async calls(
    stopPlaceIds: readonly string[],
    fromMs: number,
    toMs: number,
  ): Promise<PlannedCall[]> {
    const perDay = await Promise.all(
      serviceDaysOf(fromMs, toMs).map(async (date) => {
        const start = serviceInstant(date, 0);
        const from = Math.ceil((fromMs - start) / 1000);
        const to = Math.ceil((toMs - start) / 1000);
        if (to <= 0) return [];
        const version = await this.version(date);
        return this.callsOfDay(version.id, date, stopPlaceIds, from, to);
      }),
    );
    return canonicalCalls(perDay.flat());
  }

  /**
   * Every call on one service day of the trains with these numbers, wherever they stop: what the legs of a journeys
   * answer are joined to. The numbers are given without leading zeros.
   */
  async callsOfNumbers(date: string, numbers: readonly string[]): Promise<PlannedCall[]> {
    if (numbers.length === 0) return [];
    const { id: version } = await this.version(date);
    const result = await sql<CallRow>`
      WITH hit AS MATERIALIZED (
        SELECT t.* FROM trip t
          JOIN service_calendar c ON c.feed_version_id = ${version} AND c.service_key = t.service_key
          LEFT JOIN service_calendar_date x ON x.feed_version_id = ${version}
           AND x.service_key = t.service_key AND x.service_date = ${date}::date
         WHERE t.feed_version_id = ${version}
           AND t.short_name = ANY(${writtenNumbers(numbers)}::text[]) AND ${runsOn(date)}
      )
      SELECT h.trip_key, h.trip_pattern_id, h.route_key, h.short_name, h.category_code, h.is_foreign,
             h.first_departure_s, h.last_arrival_s, tps.stop_index, sp.stop_place_id, sp.platform_code,
             coalesce(sp.dhid, pl.dhid) AS dhid, st.arrival_s, st.departure_s, st.pickup_type, st.drop_off_type,
             p.stop_count, r.short_name AS line, r.operator_id, coalesce(o.brand_name, o.name) AS operator_name,
             tp.product,
             first_value(sp.stop_place_id) OVER (PARTITION BY h.trip_key ORDER BY tps.stop_index) AS origin_id
        FROM hit h
        JOIN trip_pattern p ON p.feed_version_id = ${version} AND p.trip_pattern_id = h.trip_pattern_id
        JOIN trip_pattern_stop tps ON tps.feed_version_id = ${version}
         AND tps.trip_pattern_id = h.trip_pattern_id
        JOIN stop_point sp ON sp.stop_point_id = tps.stop_point_id
        JOIN stop_place pl ON pl.stop_place_id = sp.stop_place_id
        JOIN stop_time st ON st.feed_version_id = ${version} AND st.trip_key = h.trip_key
         AND st.stop_index = tps.stop_index
        JOIN route r ON r.feed_version_id = ${version} AND r.route_key = h.route_key
        LEFT JOIN operator o ON o.operator_id = r.operator_id
        LEFT JOIN trip_product tp ON tp.feed_version_id = ${version} AND tp.trip_key = h.trip_key`.execute(
      this.db,
    );
    return canonicalCalls(result.rows.flatMap((row) => callOf(row, version, date) ?? []));
  }

  private async callsOfDay(
    version: number,
    date: string,
    stopPlaceIds: readonly string[],
    from: number,
    to: number,
  ): Promise<PlannedCall[]> {
    const result = await sql<CallRow>`
      WITH pat AS MATERIALIZED (
        SELECT tps.trip_pattern_id, tps.stop_index, sp.stop_place_id, sp.platform_code,
               coalesce(sp.dhid, pl.dhid) AS dhid
          FROM stop_point sp
          JOIN stop_place pl ON pl.stop_place_id = sp.stop_place_id
          JOIN trip_pattern_stop tps ON tps.stop_point_id = sp.stop_point_id
         WHERE sp.stop_place_id = ANY(${[...stopPlaceIds]}::uuid[]) AND tps.feed_version_id = ${version}
      ),
      hit AS MATERIALIZED (
        SELECT t.trip_key, t.trip_pattern_id, t.route_key, t.short_name, t.category_code, t.is_foreign,
               t.first_departure_s, t.last_arrival_s, pat.stop_index, pat.stop_place_id, pat.platform_code,
               pat.dhid, st.arrival_s, st.departure_s, st.pickup_type, st.drop_off_type
          FROM pat
          JOIN trip t ON t.feed_version_id = ${version} AND t.trip_pattern_id = pat.trip_pattern_id
           AND t.first_departure_s < ${to} AND t.last_arrival_s >= ${from}
          JOIN service_calendar c ON c.feed_version_id = ${version} AND c.service_key = t.service_key
          LEFT JOIN service_calendar_date x ON x.feed_version_id = ${version}
           AND x.service_key = t.service_key AND x.service_date = ${date}::date
          JOIN stop_time st ON st.feed_version_id = ${version} AND st.trip_key = t.trip_key
           AND st.stop_index = pat.stop_index
         WHERE ${runsOn(date)}
           AND coalesce(st.departure_s, st.arrival_s) >= ${from}
           AND coalesce(st.departure_s, st.arrival_s) < ${to}
           AND NOT (st.pickup_type = 1 AND st.drop_off_type = 1)
      )
      SELECT h.*, p.stop_count, r.short_name AS line, r.operator_id, coalesce(o.brand_name, o.name) AS operator_name,
             tp.product, os.stop_place_id AS origin_id
        FROM hit h
        JOIN trip_pattern p ON p.feed_version_id = ${version} AND p.trip_pattern_id = h.trip_pattern_id
        JOIN route r ON r.feed_version_id = ${version} AND r.route_key = h.route_key
        LEFT JOIN operator o ON o.operator_id = r.operator_id
        LEFT JOIN trip_product tp ON tp.feed_version_id = ${version} AND tp.trip_key = h.trip_key
        JOIN trip_pattern_stop ops ON ops.feed_version_id = ${version}
         AND ops.trip_pattern_id = h.trip_pattern_id AND ops.stop_index = 0
        JOIN stop_point os ON os.stop_point_id = ops.stop_point_id`.execute(this.db);
    return result.rows.flatMap((row) => callOf(row, version, date) ?? []);
  }

  /** The network of a version, read once and kept; the two newest asked for stay in memory. */
  network(version: number): Promise<TimetableNetwork> {
    return this.networks.get(String(version), NETWORK_TTL_MS, () => readNetwork(this.db, version));
  }

  /** The stops of trip patterns in running order, by `version:pattern`. */
  async patternStops(
    wanted: readonly { readonly version: number; readonly patternId: string }[],
  ): Promise<ReadonlyMap<string, readonly PatternStop[]>> {
    const versions = [...new Set(wanted.map(({ version }) => version))];
    const networks = new Map(
      await Promise.all(
        versions.map(async (version) => [version, await this.network(version)] as const),
      ),
    );
    const found = new Map<string, readonly PatternStop[]>();
    for (const { version, patternId } of wanted) {
      const network = networks.get(version);
      const key = `${version}:${patternId}`;
      if (!network || found.has(key)) continue;
      found.set(key, stopsOf(network, patternId));
    }
    return found;
  }
}

/** The stops of one pattern of a network. */
export function stopsOf(network: TimetableNetwork, patternId: string): PatternStop[] {
  return (network.patterns.get(patternId) ?? []).flatMap((index, stopIndex) => {
    const place = network.places[index];
    return place ? [{ stopIndex, stopPlaceId: place.id, name: place.name }] : [];
  });
}
