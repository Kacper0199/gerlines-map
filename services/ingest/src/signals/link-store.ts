import type { DB } from "@gerlines/db";
import { type Kysely, sql } from "kysely";
import { LINK_PRODUCER, type LinkRow } from "./notice-links.ts";

const BATCH = 5_000;

/** The first key of the advisory lock that keeps a notice parse and a link pass of one IRIS start date apart. */
export const NOTICE_DAY_LOCK = 31_707;

/**
 * Takes the transaction's advisory lock of each IRIS start date, in date order, so a parse and a link pass of one day
 * (or two passes) never write it at once and new notices never miss the links written beside them.
 */
export async function lockNoticeDays(db: Kysely<DB>, days: readonly string[]): Promise<void> {
  for (const day of [...new Set(days)].sort()) {
    await sql`SELECT pg_advisory_xact_lock(${NOTICE_DAY_LOCK}, (${day}::date - date '2000-01-01'))`.execute(
      db,
    );
  }
}

const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * Writes the link of every IRIS stop the pass read. A stop already stored takes the new link; a row whose link,
 * reason, counts and known time did not change is left as it was, its `linked_at` included, so a second pass over
 * the same answers writes nothing.
 */
export async function upsertLinks(
  db: Kysely<DB>,
  sourceId: string,
  rows: readonly LinkRow[],
): Promise<number> {
  let changed = 0;
  for (let start = 0; start < rows.length; start += BATCH) {
    const batch = rows.slice(start, start + BATCH);
    const column = <T>(pick: (row: LinkRow) => T) => batch.map(pick);
    const result = await sql`
      INSERT INTO notice_link AS l (service_date, source_id, stop_key, outcome, trip_instance_id, stop_index, method,
        decided_by, competitors, reason, known_at, producer, linked_at)
      SELECT u.service_date, ${sourceId}, u.stop_key, u.outcome, u.trip_instance_id, u.stop_index, u.method,
             u.decided_by, u.competitors, u.reason, u.known_at, ${LINK_PRODUCER}, now()
        FROM unnest(
          ${column((r) => r.serviceDate)}::date[], ${column((r) => r.stopKey)}::text[],
          ${column((r) => r.outcome)}::text[], ${column((r) => r.tripInstanceId)}::uuid[],
          ${column((r) => r.stopIndex)}::smallint[], ${column((r) => r.method)}::text[],
          ${column((r) => r.decidedBy)}::text[], ${column((r) => r.competitors)}::smallint[],
          ${column((r) => r.reason)}::text[], ${column((r) => iso(r.knownAt))}::timestamptz[]
        ) AS u(service_date, stop_key, outcome, trip_instance_id, stop_index, method, decided_by, competitors,
               reason, known_at)
      ON CONFLICT (service_date, source_id, stop_key) DO UPDATE SET
        outcome = excluded.outcome, trip_instance_id = excluded.trip_instance_id, stop_index = excluded.stop_index,
        method = excluded.method, decided_by = excluded.decided_by, competitors = excluded.competitors,
        reason = excluded.reason, known_at = excluded.known_at, producer = excluded.producer,
        linked_at = excluded.linked_at
      WHERE (l.outcome, l.trip_instance_id, l.stop_index, l.method, l.decided_by, l.competitors, l.reason,
             l.known_at, l.producer)
        IS DISTINCT FROM (excluded.outcome, excluded.trip_instance_id, excluded.stop_index, excluded.method,
             excluded.decided_by, excluded.competitors, excluded.reason, excluded.known_at, excluded.producer)`.execute(
      db,
    );
    changed += Number(result.numAffectedRows ?? 0);
  }
  return changed;
}

/**
 * The notice writer's step of ADR-0015: every notice of the given service days takes the trip instance and stop index
 * of its stop's link, or none when its stop is read and not linked; a notice whose stop the pass never read keeps what
 * it has. Neutral notices are linked like any other: the link holds no cause.
 */
export async function applyLinks(
  db: Kysely<DB>,
  sourceId: string,
  days: readonly string[],
): Promise<number> {
  if (days.length === 0) return 0;
  const result = await sql`
    UPDATE train_notice t SET trip_instance_id = l.trip_instance_id, stop_index = l.stop_index
      FROM notice_link l
     WHERE t.service_date = ANY(${[...days]}::date[]) AND t.source_id = ${sourceId}
       AND l.service_date = t.service_date AND l.source_id = t.source_id AND l.stop_key = t.stop_key
       AND (t.trip_instance_id, t.stop_index) IS DISTINCT FROM (l.trip_instance_id, l.stop_index)`.execute(
    db,
  );
  return Number(result.numAffectedRows ?? 0);
}

/**
 * Counts, for each service day the link pass has read and each IRIS class of the train, how many notices are linked
 * by each method and why the others are not, for the whole network. The count reads `train_notice_statistic`, so no
 * notice of the neutral class is in it (rule 1), and it groups by day and class only, never by a station, stop or
 * time. A day without any link row gets no count, and an earlier count of it is removed. A row whose counts did not
 * change keeps its time; a class with no notice left is removed.
 */
export async function refreshReach(
  db: Kysely<DB>,
  sourceId: string,
  days: readonly string[],
): Promise<void> {
  if (days.length === 0) return;
  await sql`
    /* place-lint reviewed: counts per IRIS start date and IRIS class over the statistic view, never per place */
    WITH counted AS (
      SELECT s.service_date,
             CASE WHEN s.train_filter IN ('F', 'N', 'S', 'D') THEN s.train_filter
                  WHEN s.train_filter IS NULL THEN 'none' ELSE 'other' END AS train_class,
             count(*)::int AS notices,
             count(*) FILTER (WHERE l.outcome = 'linked' AND l.method = 'train_number')::int AS by_train_number,
             count(*) FILTER (WHERE l.outcome = 'linked' AND l.method = 'stops_and_times')::int AS by_stops_and_times,
             count(*) FILTER (WHERE l.outcome = 'contested')::int AS contested,
             count(*) FILTER (WHERE l.outcome = 'unplaced')::int AS unplaced,
             count(*) FILTER (WHERE l.outcome = 'unmatched')::int AS unmatched,
             count(*) FILTER (WHERE l.outcome IS NULL)::int AS not_read
        FROM train_notice_statistic s
        LEFT JOIN notice_link l
          ON l.service_date = s.service_date AND l.source_id = s.source_id AND l.stop_key = s.stop_key
       WHERE s.service_date = ANY(${[...days]}::date[]) AND s.source_id = ${sourceId}
         AND EXISTS (SELECT 1 FROM notice_link x WHERE x.service_date = s.service_date AND x.source_id = s.source_id)
       GROUP BY s.service_date, 2
    ), gone AS (
      DELETE FROM notice_link_reach r
       WHERE r.service_date = ANY(${[...days]}::date[]) AND r.source_id = ${sourceId}
         AND NOT EXISTS (SELECT 1 FROM counted c
                          WHERE c.service_date = r.service_date AND c.train_class = r.train_class)
    )
    INSERT INTO notice_link_reach AS r (service_date, source_id, train_class, notices, by_train_number,
      by_stops_and_times, contested, unplaced, unmatched, not_read, producer, computed_at)
    SELECT c.service_date, ${sourceId}, c.train_class, c.notices, c.by_train_number, c.by_stops_and_times,
           c.contested, c.unplaced, c.unmatched, c.not_read, ${LINK_PRODUCER}, now()
      FROM counted c
    ON CONFLICT (service_date, source_id, train_class) DO UPDATE SET
      notices = excluded.notices, by_train_number = excluded.by_train_number,
      by_stops_and_times = excluded.by_stops_and_times, contested = excluded.contested,
      unplaced = excluded.unplaced, unmatched = excluded.unmatched, not_read = excluded.not_read,
      producer = excluded.producer, computed_at = excluded.computed_at
    WHERE (r.notices, r.by_train_number, r.by_stops_and_times, r.contested, r.unplaced, r.unmatched, r.not_read,
           r.producer)
      IS DISTINCT FROM (excluded.notices, excluded.by_train_number, excluded.by_stops_and_times,
           excluded.contested, excluded.unplaced, excluded.unmatched, excluded.not_read, excluded.producer)`.execute(
    db,
  );
}
