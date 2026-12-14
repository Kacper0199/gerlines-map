import type { DB } from "@gerlines/db";
import { RIBBON_LATE_SECONDS } from "@gerlines/schema/day-ribbon";
import { serviceInstant } from "@gerlines/schema/service-day";
import { type Kysely, type RawBuilder, sql } from "kysely";
import { runsOn } from "../boards/timetable.ts";
import { STEP_MS, type WarningSpan } from "./ribbon.ts";

/** The feeds that cover the whole country: a quarter hour without an answer of any of them was not recorded. */
const NETWORK_FEEDS = ["delfi-mobilithek-rt", "delfi-gtfs-rt", "gtfsde-rt"];
/** The day's calls of two service days sort and group in memory instead of spilling to disk. */
const MEASURED_WORK_MEM = "32MB";
const WARNING_FEEDS = ["dwd-cap-warnings-de", "dwd-cap-warnings-en"];
const LEVELS: Readonly<Record<string, WarningSpan["level"]>> = {
  Minor: 1,
  Moderate: 2,
  Severe: 3,
  Extreme: 4,
};

export interface DaySpan {
  readonly start: number;
  readonly end: number;
}

export interface MeasuredRow {
  readonly quarter: number;
  readonly running: number;
  readonly late: number;
}

const quarterSeries = (day: DaySpan) =>
  sql`generate_series(0, ${sql.lit((day.end - day.start) / STEP_MS - 1)}) AS q (quarter)`;
const quarterInstant = (day: DaySpan) =>
  sql`(${new Date(day.start)}::timestamptz + q.quarter * interval '15 minutes')`;

const FINAL_CALLS = sql`e.final_quality IS NOT NULL AND NOT e.cancelled`;

/** `normalizeTrainNumber` in SQL, as the train numbers of `trip_instance` are written. */
const TRAIN_NUMBER = sql`CASE WHEN btrim(t.short_name) ~ '^[0-9]+$'
    THEN regexp_replace(btrim(t.short_name), '^0+(?=[0-9])', '') ELSE nullif(btrim(t.short_name), '') END`;

export class RibbonStore {
  private readonly db: Kysely<DB>;

  constructor(db: Kysely<DB>) {
    this.db = db;
  }

  /**
   * The trains under way at each quarter hour by their recorded times, with the delay at the last call passed. A train
   * is read from one source, the one the statistics rank first; a call counts until the departure from the next one,
   * and the last call recorded so far until the next one is predicted, or planned with the delay the train has.
   */
  async measured(day: DaySpan, services: readonly string[]): Promise<MeasuredRow[]> {
    const start = sql`${new Date(day.start)}::timestamptz`;
    const last = sql.lit((day.end - day.start) / STEP_MS - 1);
    const step = sql.lit(STEP_MS / 1000);
    const quarterOf = (instant: RawBuilder<unknown>) =>
      sql`ceil((extract(epoch FROM ${instant}) - extract(epoch FROM ${start})) / ${step})::int`;
    return this.db.transaction().execute(async (trx) => {
      await sql`SET LOCAL work_mem = ${sql.lit(MEASURED_WORK_MEM)}`.execute(trx);
      const result = await sql<MeasuredRow>`
        WITH calls AS MATERIALIZED (
          SELECT e.trip_instance_id, e.source_id, e.stop_index,
                 coalesce(e.final_departure, e.final_arrival) AS passed,
                 coalesce(e.final_departure - e.scheduled_departure, e.final_arrival - e.scheduled_arrival) AS delay,
                 coalesce(e.predicted_departure, e.predicted_arrival) AS predicted,
                 coalesce(e.scheduled_departure, e.scheduled_arrival) AS planned
            FROM stop_event e
           WHERE e.service_date = ANY(${[...services]}::date[]) AND NOT e.cancelled
        ), pairs AS (
          SELECT trip_instance_id, source_id, min(passed) AS first_passed,
                 greatest(max(passed), max(predicted), max(planned) + greatest(max(delay), interval '0')) AS reach
            FROM calls GROUP BY trip_instance_id, source_id
        ), chosen AS (
          SELECT c.trip_instance_id, c.source_id FROM (
            SELECT DISTINCT ON (p.trip_instance_id) p.trip_instance_id, p.source_id, p.first_passed, p.reach
              FROM pairs p JOIN trip_instance ti ON ti.trip_instance_id = p.trip_instance_id
             WHERE p.first_passed IS NOT NULL
             ORDER BY p.trip_instance_id, stat_source_key(ti.category_code, p.source_id, 'live')) c
           WHERE c.first_passed <= ${start} + ${last} * ${step} * interval '1 second' AND c.reach > ${start}
        ), legs AS (
          SELECT c.passed, c.delay,
                 coalesce(
                   lead(c.passed) OVER (PARTITION BY c.trip_instance_id, c.passed IS NULL ORDER BY c.stop_index),
                   lead(c.predicted) OVER following,
                   lead(c.planned) OVER following + greatest(c.delay, interval '0')) AS until
            FROM calls c JOIN chosen USING (trip_instance_id, source_id)
          WINDOW following AS (PARTITION BY c.trip_instance_id ORDER BY c.stop_index)
        ), spans AS (
          SELECT greatest(0, ${quarterOf(sql`l.passed`)}) AS first,
                 least(${last}, ${quarterOf(sql`l.until`)} - 1) AS last,
                 l.delay >= ${sql.lit(RIBBON_LATE_SECONDS)} * interval '1 second' AS late
            FROM legs l
           WHERE l.delay IS NOT NULL AND l.until > ${start}
             AND l.passed <= ${start} + ${last} * ${step} * interval '1 second'
        ), steps AS (
          SELECT first AS quarter, 1 AS running, late::int AS late FROM spans WHERE first <= last
          UNION ALL
          SELECT last + 1, -1, -late::int FROM spans WHERE first <= last
        ), totals AS (
          SELECT q.quarter,
                 sum(coalesce(s.running, 0)) OVER (ORDER BY q.quarter) AS running,
                 sum(coalesce(s.late, 0)) OVER (ORDER BY q.quarter) AS late
            FROM ${quarterSeries(day)}
            LEFT JOIN (SELECT quarter, sum(running) AS running, sum(late) AS late FROM steps GROUP BY quarter) s
              USING (quarter)
        )
        SELECT quarter, running::int AS running, late::int AS late FROM totals WHERE running > 0`.execute(
        trx,
      );
      return result.rows;
    });
  }

  /**
   * The trains of a service day under way by the timetable for which no call was recorded, neither served nor
   * cancelled, told by its trip instance: a train the timetable files twice, or one recorded under another timetable
   * version, counts once.
   */
  async unmeasured(
    day: DaySpan,
    service: string,
    version: number,
  ): Promise<{ readonly quarter: number; readonly running: number }[]> {
    const zero = new Date(serviceInstant(service, 0));
    const result = await sql<{ quarter: number; running: number }>`
      WITH recorded AS MATERIALIZED (
        SELECT DISTINCT ti.operator_id, ti.train_number, ti.origin_stop_place_id, ti.origin_departure
          FROM stop_event e JOIN trip_instance ti ON ti.trip_instance_id = e.trip_instance_id
         WHERE e.service_date = ${service}::date AND (e.final_quality IS NOT NULL OR e.cancelled)
      ), filed AS MATERIALIZED (
        SELECT t.trip_key, r.operator_id, ${TRAIN_NUMBER} AS train_number, sp.stop_place_id AS origin,
               ${zero}::timestamptz + t.first_departure_s * interval '1 second' AS departs,
               ${zero}::timestamptz + t.last_arrival_s * interval '1 second' AS arrives
          FROM trip t
          JOIN route r ON r.feed_version_id = t.feed_version_id AND r.route_key = t.route_key
          JOIN trip_pattern_stop o ON o.feed_version_id = t.feed_version_id
           AND o.trip_pattern_id = t.trip_pattern_id AND o.stop_index = 0
          JOIN stop_point sp ON sp.stop_point_id = o.stop_point_id
          JOIN service_calendar c ON c.feed_version_id = ${version} AND c.service_key = t.service_key
          LEFT JOIN service_calendar_date x ON x.feed_version_id = ${version} AND x.service_key = t.service_key
           AND x.service_date = ${service}::date
         WHERE t.feed_version_id = ${version} AND ${runsOn(service)}
      ), instances AS MATERIALIZED (
        SELECT DISTINCT ON (operator_id, train_number, origin, departs) *
          FROM filed ORDER BY operator_id, train_number, origin, departs, trip_key
      ), planned AS MATERIALIZED (
        SELECT i.departs, i.arrives FROM instances i
          LEFT JOIN recorded r ON coalesce(r.operator_id, '') = coalesce(i.operator_id, '')
           AND coalesce(r.train_number, '') = coalesce(i.train_number, '')
           AND r.origin_stop_place_id = i.origin AND r.origin_departure = i.departs
         WHERE r.origin_departure IS NULL
      )
      SELECT q.quarter, count(*)::int AS running
        FROM ${quarterSeries(day)}
        JOIN planned p ON p.departs <= ${quarterInstant(day)} AND p.arrives > ${quarterInstant(day)}
       GROUP BY q.quarter`.execute(this.db);
    return result.rows;
  }

  /** The quarter hours in whose last 15 minutes an answer of a nationwide feed was recorded. */
  async recorded(day: DaySpan): Promise<ReadonlySet<number>> {
    const result = await sql<{ quarter: number }>`
      SELECT q.quarter FROM ${quarterSeries(day)}
       WHERE EXISTS (
         SELECT 1 FROM rt_payload p
          WHERE p.source_id = ANY(${NETWORK_FEEDS}::text[]) AND p.error IS NULL
            AND p.observed_at > ${quarterInstant(day)} - interval '15 minutes'
            AND p.observed_at <= ${quarterInstant(day)} + interval '1 minute')`.execute(this.db);
    return new Set(result.rows.map(({ quarter }) => quarter));
  }

  /** The official weather warnings whose validity touches the day; police rows and those not for display stay out. */
  async warnings(day: DaySpan): Promise<WarningSpan[]> {
    const result = await sql<{
      event_code: string;
      severity: string;
      known: number;
      starts: number;
      expires: number | null;
      closed: number | null;
      names: WarningSpan["names"] | null;
    }>`
      SELECT v.event_code, v.severity, (extract(epoch FROM v.known_at) * 1000)::float8 AS known,
             (extract(epoch FROM v.starts) * 1000)::float8 AS starts,
             (extract(epoch FROM v.expires_at) * 1000)::float8 AS expires,
             (extract(epoch FROM v.closed_at) * 1000)::float8 AS closed,
             (SELECT jsonb_agg(DISTINCT jsonb_build_object('language', t.language, 'name', btrim(t.event)))
                FROM warning_text_shown t
               WHERE t.warning_version_id = v.warning_version_id AND btrim(t.event) <> '') AS names
        FROM (SELECT w.*, coalesce(w.onset_at, w.effective_at, w.start_at, w.sent_at, w.known_at) AS starts
                FROM warning_version w) v
       WHERE v.feed = 'dwd_cap' AND v.display = 'show' AND NOT v.police
         AND v.msg_type IS DISTINCT FROM 'Cancel' AND (v.status IS NULL OR v.status = 'Actual')
         AND v.event_code IS NOT NULL
         AND v.starts < ${new Date(day.end)}
         AND (v.expires_at IS NULL OR v.expires_at >= ${new Date(day.start)})
       ORDER BY v.known_at, v.warning_version_id`.execute(this.db);
    return result.rows.flatMap((row) => {
      const level = LEVELS[row.severity];
      if (!level) return [];
      return [
        {
          eventCode: row.event_code,
          level,
          knownAt: row.known,
          from: row.starts,
          expiresAt: row.expires,
          closedAt: row.closed,
          names: row.names ?? [],
        },
      ];
    });
  }

  /** When the first warning file of the day was recorded, in epoch ms. */
  async firstWarningFile(day: DaySpan): Promise<number | null> {
    const result = await sql<{ first: number | null }>`
      SELECT (extract(epoch FROM min(observed_at)) * 1000)::float8 AS first FROM signal_payload
       WHERE source_id = ANY(${WARNING_FEEDS}::text[])
         AND observed_at >= ${new Date(day.start)} AND observed_at < ${new Date(day.end)}`.execute(
      this.db,
    );
    return result.rows[0]?.first ?? null;
  }

  async sourceIds(services: readonly string[]): Promise<string[]> {
    const result = await sql<{ source_id: string }>`
      SELECT DISTINCT e.source_id FROM stop_event e
       WHERE e.service_date = ANY(${[...services]}::date[]) AND ${FINAL_CALLS}
       ORDER BY 1`.execute(this.db);
    return result.rows.map((row) => row.source_id);
  }
}
