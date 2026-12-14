import type { DB } from "@gerlines/db";
import { normalizeTrainNumber } from "@gerlines/schema/ids";
import { serviceInstant } from "@gerlines/schema/service-day";
import { chooseSource } from "@gerlines/schema/source-priority";
import { type Kysely, sql } from "kysely";
import { monotonicNow } from "../monotonic.ts";
import { trainRecordOf } from "../search/timetable-source.ts";
import { epochMs } from "./epoch-ms.ts";
import type { TimetableNetwork } from "./network.ts";
import { Memo, runsOn, type TimetableReader, type TrainFacts } from "./timetable.ts";

interface Place {
  readonly stopPlaceId: string;
  readonly name: string;
}

/** One trip of the timetable on a service day, times in epoch ms. */
export interface DayTrip {
  readonly tripInstanceId: string;
  readonly serviceDate: string;
  readonly version: number;
  readonly tripKey: string;
  readonly routeKey: string;
  readonly patternId: string;
  readonly departure: number;
  readonly arrival: number;
  readonly origin: Place;
  readonly destination: Place;
  readonly train: TrainFacts;
}

const DAYS_MAX = 4;
const DAY_TTL_MS = 60 * 60_000;
const TRIPS_PER_STATEMENT = 250;
const STATEMENTS_MAX = 5;
const BEFORE_MS = 24 * 3_600_000;

/** One trip of the day as the timetable holds it; its train is worked out only when it is asked for (`tripOf`). */
export interface DayRow {
  readonly tripKey: string;
  readonly routeKey: string;
  readonly patternId: string;
  readonly number: string | null;
  readonly category: string;
  readonly foreign: boolean;
  readonly product: string | null;
  readonly departureS: number;
  readonly arrivalS: number;
}

/** The trips of one service day with the network they run on. */
export interface ServiceDay {
  readonly date: string;
  readonly network: TimetableNetwork;
  readonly rows: readonly DayRow[];
}

export function tripOf(day: ServiceDay, row: DayRow): DayTrip | null {
  const { network, date } = day;
  const route = network.routes.get(row.routeKey);
  const stops = network.patterns.get(row.patternId) ?? [];
  const origin = network.places[stops[0] ?? -1];
  const destination = network.places[stops.at(-1) ?? -1];
  if (!route || !origin || !destination) return null;
  const record = trainRecordOf({
    trip_key: row.tripKey,
    service_date: date,
    short_name: row.number,
    category_code: row.category,
    is_foreign: row.foreign,
    line: route.name,
    product: row.product,
    product_source: null,
    operator_id: route.operatorId,
    operator_name: route.operatorName,
    first_departure_s: row.departureS,
    last_arrival_s: row.arrivalS,
    origin_id: origin.id,
    origin_name: origin.name,
    destination_id: destination.id,
    destination_name: destination.name,
  });
  if (record === null) return null;
  return {
    tripInstanceId: record.id,
    serviceDate: date,
    version: network.version,
    tripKey: row.tripKey,
    routeKey: row.routeKey,
    patternId: row.patternId,
    departure: serviceInstant(date, row.departureS),
    arrival: serviceInstant(date, row.arrivalS),
    origin: record.origin,
    destination: record.destination,
    train: {
      title: record.title,
      productName: record.productName,
      line: record.line,
      trainNumber: record.trainNumber,
      category: record.category,
      foreign: record.foreign,
      operator:
        route.operatorId !== null && record.operator !== null
          ? { id: route.operatorId, name: record.operator }
          : null,
    },
  };
}

/**
 * The rows of one trip per trip instance, the one with the smallest trip key, so a train the timetable files twice is
 * counted once wherever rows are counted. The key is what `tripInstanceId` hashes within one service day.
 */
export function canonicalRows(
  network: Pick<TimetableNetwork, "routes" | "patterns">,
  rows: readonly DayRow[],
): DayRow[] {
  const kept = new Map<string, DayRow>();
  for (const row of rows) {
    const route = network.routes.get(row.routeKey);
    const origin = network.patterns.get(row.patternId)?.[0];
    const key =
      route === undefined || origin === undefined
        ? row.tripKey
        : [route.operatorId, normalizeTrainNumber(row.number), origin, row.departureS].join("|");
    const held = kept.get(key);
    if (!held || row.tripKey < held.tripKey) kept.set(key, row);
  }
  return [...kept.values()];
}

/** The trips of the rows, a train the timetable files twice once, by its smallest trip key. */
export function tripsOf(day: ServiceDay, rows: readonly DayRow[]): DayTrip[] {
  const trips = new Map<string, DayTrip>();
  for (const row of rows) {
    const trip = tripOf(day, row);
    if (!trip) continue;
    const held = trips.get(trip.tripInstanceId);
    if (!held || trip.tripKey < held.tripKey) trips.set(trip.tripInstanceId, trip);
  }
  return [...trips.values()];
}

/** The trips of whole service days, each day read once and kept in memory. */
export class DayTrips {
  private readonly timetable: TimetableReader;
  private readonly days: Memo<ServiceDay>;

  constructor(timetable: TimetableReader, now: () => number = monotonicNow) {
    this.timetable = timetable;
    this.days = new Memo(DAYS_MAX, now);
  }

  async of(date: string): Promise<ServiceDay> {
    const { id } = await this.timetable.version(date);
    return this.days.get(`${id}:${date}`, DAY_TTL_MS, async () => {
      const [network, rows] = await Promise.all([this.timetable.network(id), this.read(id, date)]);
      return { date, network, rows: canonicalRows(network, rows) };
    });
  }

  /** Whether the trips of the day are in memory or being read. */
  holds(date: string): boolean {
    return this.days.holds((key) => key.endsWith(`:${date}`));
  }

  private async read(version: number, date: string): Promise<readonly DayRow[]> {
    const result = await sql<DayRow>`
      SELECT t.trip_key AS "tripKey", t.route_key AS "routeKey", t.trip_pattern_id::text AS "patternId",
             t.short_name AS number, t.category_code AS category, t.is_foreign AS "foreign", tp.product,
             t.first_departure_s AS "departureS", t.last_arrival_s AS "arrivalS"
        FROM trip t
        JOIN service_calendar c ON c.feed_version_id = ${version} AND c.service_key = t.service_key
        LEFT JOIN service_calendar_date x ON x.feed_version_id = ${version} AND x.service_key = t.service_key
         AND x.service_date = ${date}::date
        LEFT JOIN trip_product tp ON tp.feed_version_id = ${version} AND tp.trip_key = t.trip_key
       WHERE t.feed_version_id = ${version} AND ${runsOn(date)}`.execute(this.timetable.db);
    return result.rows;
  }
}

/** What one source last said about one stop of a trip by the instant asked, times in epoch ms. */
export interface StopForecast {
  readonly stopIndex: number;
  readonly arrival: number | null;
  readonly departure: number | null;
  readonly arrivalDelayS: number | null;
  readonly departureDelayS: number | null;
  readonly cancelled: boolean;
}

export interface TripForecast {
  readonly sourceId: string;
  readonly stops: ReadonlyMap<number, StopForecast>;
}

interface ForecastRow {
  id: string;
  source_id: string;
  stop_index: number;
  observed: number;
  arrival: number | null;
  departure: number | null;
  arrival_delay_s: number | null;
  departure_delay_s: number | null;
  cancelled: boolean;
}

/** The whole trips as known at `at`, each from the one source `chooseSource` picks; trips without realtime are left out. */
export async function tripForecasts(
  db: Kysely<DB>,
  trips: readonly DayTrip[],
  at: number,
): Promise<ReadonlyMap<string, TripForecast>> {
  const found = new Map<string, TripForecast>();
  const slices: DayTrip[][] = [];
  for (let start = 0; start < trips.length; start += TRIPS_PER_STATEMENT) {
    slices.push(trips.slice(start, start + TRIPS_PER_STATEMENT));
  }
  const worker = async () => {
    for (let slice = slices.shift(); slice; slice = slices.shift()) {
      for (const [id, forecast] of await forecastsOf(db, slice, at)) found.set(id, forecast);
    }
  };
  await Promise.all(Array.from({ length: STATEMENTS_MAX }, worker));
  return found;
}

async function forecastsOf(
  db: Kysely<DB>,
  trips: readonly DayTrip[],
  at: number,
): Promise<[string, TripForecast][]> {
  const from = new Date(Math.min(...trips.map(({ departure }) => departure)) - BEFORE_MS);
  const ids = trips.map(({ tripInstanceId }) => tripInstanceId);
  const [rows, spans] = await Promise.all([
    sql<ForecastRow>`
      SELECT w.id::text AS id, f.source_id, f.stop_index, ${epochMs("f.observed_at")} AS observed,
             ${epochMs("f.predicted_arrival")} AS arrival, ${epochMs("f.predicted_departure")} AS departure,
             f.arrival_delay_s, f.departure_delay_s, f.cancelled
        FROM unnest(${ids}::uuid[]) AS w (id)
       CROSS JOIN LATERAL (
         SELECT DISTINCT ON (f.source_id, f.stop_index) f.*
           FROM stop_event_forecast f
          WHERE f.trip_instance_id = w.id AND f.observed_at >= ${from} AND f.observed_at <= ${new Date(at)}
          ORDER BY f.source_id, f.stop_index, f.observed_at DESC
       ) f`.execute(db),
    sql<{ id: string; source_id: string; last: number }>`
      SELECT trip_instance_id::text AS id, source_id, ${epochMs("last_observed_at")} AS last
        FROM trip_instance_source WHERE trip_instance_id = ANY(${ids}::uuid[])`.execute(db),
  ]);
  const last = new Map(spans.rows.map((row) => [`${row.id}:${row.source_id}`, row.last]));
  const byTrip = new Map<string, Map<string, ForecastRow[]>>();
  for (const row of rows.rows) {
    const sources = byTrip.get(row.id) ?? new Map<string, ForecastRow[]>();
    const held = sources.get(row.source_id) ?? [];
    held.push(row);
    sources.set(row.source_id, held);
    byTrip.set(row.id, sources);
  }
  return trips.flatMap((trip): [string, TripForecast][] => {
    const sources = byTrip.get(trip.tripInstanceId);
    if (!sources) return [];
    const activity = [...sources].map(([sourceId, held]) => {
      const seen = held.map((row) => row.observed);
      const reported = last.get(`${trip.tripInstanceId}:${sourceId}`) ?? Math.max(...seen);
      return {
        sourceId,
        firstSeen: Math.floor(Math.min(...seen) / 1000),
        lastSeen: Math.floor(Math.min(at, Math.max(reported, ...seen)) / 1000),
      };
    });
    const chosen = chooseSource(trip.train.category, null, activity, Math.floor(at / 1000));
    const held = chosen && sources.get(chosen.sourceId);
    if (!chosen || !held) return [];
    const stops = new Map(
      held.map((row) => [
        row.stop_index,
        {
          stopIndex: row.stop_index,
          arrival: row.arrival,
          departure: row.departure,
          arrivalDelayS: row.arrival_delay_s,
          departureDelayS: row.departure_delay_s,
          cancelled: row.cancelled,
        },
      ]),
    );
    return [[trip.tripInstanceId, { sourceId: chosen.sourceId, stops }]];
  });
}
