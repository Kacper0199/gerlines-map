import type { DB } from "@gerlines/db";
import { TrainDetail } from "@gerlines/schema";
import { addDays, localDate } from "@gerlines/schema/service-day";
import { type Kysely, sql } from "kysely";
import { buildTrainDetail } from "./build.ts";
import type { DetailRef } from "./model.ts";
import type { DetailRepository } from "./repository.ts";

export type { DetailRef } from "./model.ts";
export { DetailRepository } from "./repository.ts";

/**
 * The detail of one trip instance as the recorded history knew it at `at` (epoch milliseconds): the stop rows of
 * `stop_event_forecast` known by then laid over the timetable, built as the live detail is, marked
 * `recorded`. Null when the database holds too little to build it.
 */
export async function recordedDetail(
  repository: Pick<DetailRepository, "load">,
  ref: DetailRef,
  at: number,
): Promise<TrainDetail | null> {
  const loaded = await repository.load([ref], at, "history");
  const instance = loaded.instances.find(
    (candidate) => candidate.ref.tripInstanceId === ref.tripInstanceId,
  );
  if (!instance) return null;
  const result = buildTrainDetail({
    ...instance,
    asOf: at,
    timetableVersion: String(ref.feedVersionId ?? instance.trip?.feedVersionId ?? 0),
    version: Math.floor(at / 1000),
    places: loaded.places,
    operators: loaded.operators,
    sources: loaded.sources,
    feedObservedAt: loaded.feedObservedAt,
    tick: null,
  });
  if (!result.ok) return null;
  const detail = { ...result.detail, provenance: { ...result.detail.provenance, recorded: true } };
  const checked = TrainDetail.safeParse(detail);
  return checked.success ? checked.data : null;
}

/** The instance realtime recorded under this id on the service day of `at` or the day before, null when none. */
export async function recordedInstanceRef(
  db: Kysely<DB>,
  tripInstanceId: string,
  at: number,
): Promise<DetailRef | null> {
  const today = localDate(at);
  const result = await sql<{
    service_date: string;
    feed_version_id: number | null;
    trip_key: string | null;
  }>`
    SELECT service_date::text AS service_date, feed_version_id, trip_key
      FROM trip_instance
     WHERE trip_instance_id = ${tripInstanceId}::uuid
       AND service_date = ANY(${[addDays(today, -1), today]}::date[])
     ORDER BY service_date DESC
     LIMIT 1`.execute(db);
  const row = result.rows[0];
  if (!row) return null;
  return {
    tripInstanceId,
    serviceDate: row.service_date,
    feedVersionId: row.feed_version_id,
    tripKey: row.trip_key,
    frameKey: null,
  };
}
