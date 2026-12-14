import type { DB } from "@gerlines/db";
import type { RunningTrain } from "@gerlines/schema/pickers";
import { chooseSource } from "@gerlines/schema/source-priority";
import { type Kysely, sql } from "kysely";
import { isMissingTable } from "../search/timetable-source.ts";
import type { DayTrip } from "./day-trips.ts";
import type { PatternStop } from "./timetable.ts";

/** What one source says at an instant of where a trip stands, times in epoch ms. */
export interface Standing {
  readonly sourceId: string;
  readonly firstSeen: number;
  readonly lastSeen: number;
  readonly cancelled: boolean;
  /** Predicted departure from the trip's first stop. */
  readonly start: number | null;
  /** The last stop index the source names, cancelled or not. */
  readonly knownIndex: number;
  /** The last stop still served, with its time. */
  readonly endTime: number | null;
  readonly passedDelayS: number | null;
  readonly passed: boolean;
  readonly nextIndex: number | null;
  readonly nextTime: number | null;
  readonly nextDelayS: number | null;
}

const TRIPS_PER_STATEMENT = 400;
const STATEMENTS_MAX = 6;
const BEFORE_MS = 24 * 3_600_000;

const ms = (value: ReturnType<typeof sql>) => sql`(extract(epoch FROM ${value}) * 1000)::float8`;

/** A trip whose standing is read, with the index of the last stop of its pattern. */
export type StandingTrip = Pick<DayTrip, "tripInstanceId" | "departure" | "arrival"> & {
  readonly lastIndex: number;
};

/**
 * Whether a trip may still run at `at` only by a source's word: its timetable has it arrived by then. Such a trip runs
 * only when the end the chosen source gives lies after `at`, so it is left out when every source that has spoken of it
 * last said it serves a stop at or after the last one of its pattern by `at` (`readSlice`).
 */
export function arrivedByTimetable(trip: Pick<DayTrip, "arrival">, at: number): boolean {
  return trip.arrival <= at;
}

/**
 * Where trips stand at `at` by the newest prediction of each source and stop known by then, folded in the database to
 * one row per trip and source: a whole network is some 4,000 trips of about 20 stops. A trip its timetable has arrived
 * by `at` that no source keeps running past `at` gets no standing: `runningState` would leave it out with any of them,
 * and most trips looked at are such, so this saves reading their stops.
 */
export async function readStandings(
  db: Kysely<DB>,
  trips: readonly StandingTrip[],
  at: number,
): Promise<ReadonlyMap<string, readonly Standing[]>> {
  const found = new Map<string, Standing[]>();
  const slices: StandingTrip[][] = [];
  for (let start = 0; start < trips.length; start += TRIPS_PER_STATEMENT) {
    slices.push(trips.slice(start, start + TRIPS_PER_STATEMENT));
  }
  const worker = async () => {
    for (let slice = slices.shift(); slice; slice = slices.shift()) {
      for (const { id, ...standing } of await readSlice(db, slice, at)) {
        const held = found.get(id);
        if (held) held.push(standing);
        else found.set(id, [standing]);
      }
    }
  };
  await Promise.all(Array.from({ length: STATEMENTS_MAX }, worker));
  return found;
}

async function readSlice(
  db: Kysely<DB>,
  trips: readonly StandingTrip[],
  at: number,
): Promise<(Standing & { readonly id: string })[]> {
  const from = new Date(Math.min(...trips.map(({ departure }) => departure)) - BEFORE_MS);
  const ids = trips.map(({ tripInstanceId }) => tripInstanceId);
  const lastIndexes = trips.map(({ lastIndex }) => lastIndex);
  const arrived = trips.map((trip) => arrivedByTimetable(trip, at));
  const now = new Date(at);
  const reached = sql`coalesce(f.predicted_departure, f.predicted_arrival)`;
  const due = sql`coalesce(f.predicted_arrival, f.predicted_departure)`;
  const served = sql`NOT f.cancelled`;
  const last = (value: ReturnType<typeof sql>, filter: ReturnType<typeof sql>) =>
    sql`(array_agg(${value} ORDER BY f.stop_index DESC) FILTER (WHERE ${filter}))[1]`;
  const first = (value: ReturnType<typeof sql>, filter: ReturnType<typeof sql>) =>
    sql`(array_agg(${value} ORDER BY f.stop_index) FILTER (WHERE ${filter}))[1]`;
  const passed = sql`${served} AND ${reached} <= ${now}`;
  const ahead = sql`${served} AND ${due} > ${now}`;
  const result = await sql<Standing & { readonly id: string }>`
    SELECT w.id::text AS id, s."sourceId", s."firstSeen",
           greatest(s."lastSeen", least(${at}::float8, ${ms(sql`src.last_observed_at`)})) AS "lastSeen",
           s.cancelled, s.start, s."knownIndex", s."endTime", s."passedDelayS", s.passed, s."nextIndex",
           s."nextTime", s."nextDelayS"
      FROM unnest(${ids}::uuid[], ${lastIndexes}::int[], ${arrived}::boolean[]) AS w (id, last_index, arrived)
     CROSS JOIN LATERAL (
       SELECT f.source_id AS "sourceId", ${ms(sql`min(f.observed_at)`)} AS "firstSeen",
              ${ms(sql`max(f.observed_at)`)} AS "lastSeen", bool_and(f.cancelled) AS cancelled,
              ${ms(sql`min(f.predicted_departure) FILTER (WHERE f.stop_index = 0)`)} AS start,
              max(f.stop_index)::int AS "knownIndex",
              ${ms(last(due, served))} AS "endTime",
              ${last(sql`coalesce(f.departure_delay_s, f.arrival_delay_s)`, passed)} AS "passedDelayS",
              coalesce(bool_or(${passed}), false) AS passed,
              ${first(sql`f.stop_index::int`, ahead)} AS "nextIndex",
              ${ms(first(due, ahead))} AS "nextTime",
              ${first(sql`coalesce(f.arrival_delay_s, f.departure_delay_s)`, ahead)} AS "nextDelayS"
         FROM (
           SELECT DISTINCT ON (f.source_id, f.stop_index) f.*
             FROM stop_event_forecast f
            WHERE f.trip_instance_id = w.id AND f.observed_at >= ${from} AND f.observed_at <= ${now}
            ORDER BY f.source_id, f.stop_index, f.observed_at DESC
         ) f
        GROUP BY f.source_id
     ) s
      LEFT JOIN trip_instance_source src ON src.trip_instance_id = w.id AND src.source_id = s."sourceId"
     WHERE NOT w.arrived OR EXISTS (
       SELECT 1 FROM trip_instance_source spoken
        WHERE spoken.trip_instance_id = w.id AND spoken.first_observed_at <= ${now}
          AND NOT EXISTS (
            SELECT 1 FROM (
              SELECT f.cancelled, ${due} AS due
                FROM stop_event_forecast f
               WHERE f.trip_instance_id = w.id AND f.source_id = spoken.source_id AND f.stop_index >= w.last_index
                 AND f.observed_at >= ${from} AND f.observed_at <= ${now}
               ORDER BY f.stop_index DESC, f.observed_at DESC
               LIMIT 1
            ) ended
             WHERE NOT ended.cancelled AND (ended.due IS NULL OR ended.due <= ${now})))`.execute(
    db,
  );
  return result.rows;
}

/** The standing of the source the live map's rule picks. */
export function chosenStanding(
  category: string,
  standings: readonly Standing[],
  at: number,
): Standing | null {
  const chosen = chooseSource(
    category,
    null,
    standings.map(({ sourceId, firstSeen, lastSeen }) => ({
      sourceId,
      firstSeen: Math.floor(firstSeen / 1000),
      lastSeen: Math.floor(lastSeen / 1000),
    })),
    Math.floor(at / 1000),
  );
  return standings.find(({ sourceId }) => sourceId === chosen?.sourceId) ?? null;
}

export type RunningState = Pick<RunningTrain, "delaySeconds" | "next">;

function endOf(
  trip: Pick<DayTrip, "arrival">,
  stops: readonly PatternStop[],
  { knownIndex, endTime }: Standing,
): number {
  if (endTime === null) return trip.arrival;
  return knownIndex >= stops.length - 1 ? endTime : Math.max(endTime, trip.arrival);
}

/**
 * Where a trip stands at `at`: its delay and next call, or null when it has not left, has arrived or does not run. A
 * source that names the trip's last stop tells its end, also when that stop is cancelled; one that stops earlier does
 * not end the trip before its scheduled arrival.
 */
export function runningState(
  trip: Pick<DayTrip, "departure" | "arrival">,
  stops: readonly PatternStop[],
  standing: Standing | null,
  at: number,
): RunningState | null {
  if (!standing) {
    return trip.departure <= at && trip.arrival > at ? { delaySeconds: null, next: null } : null;
  }
  if (standing.cancelled) return null;
  const left = standing.passed || (standing.start ?? trip.departure) <= at;
  if (!left || endOf(trip, stops, standing) <= at) return null;
  const stop = standing.nextIndex === null ? undefined : stops[standing.nextIndex];
  return {
    delaySeconds: standing.passedDelayS ?? standing.nextDelayS,
    next:
      stop && standing.nextTime !== null
        ? {
            stopPlaceId: stop.stopPlaceId,
            name: stop.name,
            arrival: new Date(standing.nextTime).toISOString(),
          }
        : null,
  };
}

/**
 * The patterns among `patternIds` the map draws: linked for `version` to a shape that passed the track checks, as the
 * map's packs hold only those. Without the shape tables none is drawn.
 */
export async function readDrawnPatterns(
  db: Kysely<DB>,
  version: number,
  patternIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (patternIds.length === 0) return new Set();
  try {
    const result = await sql<{ readonly pattern: string }>`
      SELECT link.trip_pattern_id::text AS pattern
        FROM trip_pattern_shape link JOIN shape_pattern s ON s.shape_hash = link.shape_hash
       WHERE link.feed_version_id = ${version} AND link.trip_pattern_id = ANY(${[...patternIds]}::uuid[])
         AND s.qa_status = 'pass'`.execute(db);
    return new Set(result.rows.map(({ pattern }) => pattern));
  } catch (error) {
    if (isMissingTable(error)) return new Set();
    throw error;
  }
}

export interface ScheduledNext {
  readonly stopIndex: number;
  readonly arrivalS: number;
}

/** The next scheduled call after `afterS` (seconds of the service day) of trips whose realtime names none. */
export async function readScheduledNext(
  db: Kysely<DB>,
  version: number,
  trips: readonly { readonly tripKey: string; readonly afterS: number }[],
): Promise<ReadonlyMap<string, ScheduledNext>> {
  if (trips.length === 0) return new Map();
  const result = await sql<ScheduledNext & { readonly tripKey: string }>`
    SELECT w.trip_key AS "tripKey", n.stop_index::int AS "stopIndex", n.arrival_s AS "arrivalS"
      FROM unnest(${trips.map(({ tripKey }) => tripKey)}::text[], ${trips.map(({ afterS }) => afterS)}::int[])
             AS w (trip_key, after_s)
     CROSS JOIN LATERAL (
       SELECT st.stop_index, coalesce(st.arrival_s, st.departure_s) AS arrival_s
         FROM stop_time st
        WHERE st.feed_version_id = ${version} AND st.trip_key = w.trip_key
          AND coalesce(st.arrival_s, st.departure_s) > w.after_s
        ORDER BY st.stop_index LIMIT 1
     ) n`.execute(db);
  return new Map(result.rows.map(({ tripKey, ...next }) => [tripKey, next]));
}
