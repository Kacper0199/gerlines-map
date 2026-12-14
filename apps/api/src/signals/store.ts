import type { DB } from "@gerlines/db";
import { type Kysely, sql } from "kysely";
import { SHOWN_HIM_CATEGORIES } from "./persons.ts";
import { SERVABLE_SOURCE_IDS } from "./sources.ts";

type When = Date | string;

export interface StationRow {
  readonly stop_place_id: string;
  readonly name: string;
  readonly eva: number | null;
}

/** Where a stop place lies: WGS 84 degrees, and its ground height of the newest reference feed (`stop_place_height`). */
export interface StationPlaceRow {
  readonly lat: number | null;
  readonly lon: number | null;
  readonly height_m: number | null;
}

export interface StationWarningRow {
  readonly warning_version_id: string;
  readonly relation: string;
  readonly area_kind: string | null;
  readonly area_id: number | null;
  readonly altitude_m: number | null;
  readonly ceiling_m: number | null;
  readonly height_rule: string;
}

export interface WarningVersionRow {
  readonly warning_version_id: string;
  readonly feed: string;
  readonly source_id: string;
  readonly display: string;
  readonly msg_type: string | null;
  readonly sender: string | null;
  readonly event_code: string | null;
  readonly event_groups: string[] | null;
  readonly severity: string | null;
  readonly urgency: string | null;
  readonly certainty: string | null;
  readonly sent_at: When | null;
  readonly valid_from: When | null;
  readonly expires_at: When | null;
  readonly known_at: When;
  readonly attribution: string;
  readonly police: boolean;
}

export interface WarningTextRow {
  readonly warning_version_id: string;
  readonly language: string;
  readonly event: string | null;
  readonly headline: string | null;
  readonly description: string | null;
  readonly instruction: string | null;
  readonly sender_name: string | null;
  readonly web: string | null;
  readonly source_line: string;
  readonly source_updated_at: When | null;
  readonly known_at: When;
  readonly text_source_id: string;
}

export interface AreaRow {
  readonly area_kind: string;
  readonly area_id: number | null;
  readonly name: string | null;
  readonly land_code: string | null;
  readonly warning_ids: string[];
  readonly geometry: Record<string, unknown> | string | null;
  readonly geometry_credit: string | null;
  readonly source_id: string | null;
  readonly total: number | string;
}

/**
 * A notice read through `train_notice_board`. The query itself nulls every field of a neutral row that rule 1 does
 * not allow (code, category, priority, validity, issue time, detail, notice key, stop key and the sighting times);
 * the serialiser drops them again (D-086, two layers).
 */
export interface NoticeRow {
  readonly neutral: boolean | null;
  readonly cause_code: string | null;
  readonly kind: string | null;
  readonly code: number | null;
  readonly category: string | null;
  readonly priority: number | null;
  readonly valid_from: When | null;
  readonly valid_to: When | null;
  readonly issued_at: When | null;
  readonly detail: Record<string, string | null> | null;
  readonly notice_key: string | null;
  readonly message_count: number | null;
  readonly first_observed_at: When | null;
  readonly last_observed_at: When | null;
  readonly ended_at: When | null;
  readonly station_eva: number;
  readonly train_category: string | null;
  readonly train_number: string | null;
  readonly train_line: string | null;
  readonly scheduled_at: When | null;
  readonly trip_instance_id: string | null;
  readonly stop_index: number | null;
  readonly link_method: string | null;
  readonly source_id: string;
}

/** One stored count of the linked share of a service day, for one IRIS class of train (no place, no neutral row). */
export interface ReachRow {
  readonly service_date: string | Date;
  readonly train_class: string;
  readonly notices: number;
  readonly by_train_number: number;
  readonly by_stops_and_times: number;
  readonly contested: number;
  readonly unplaced: number;
  readonly unmatched: number;
  readonly not_read: number;
  readonly computed_at: When;
}

export interface FacilityRow {
  readonly equipment_number: string | number;
  readonly type: string;
  readonly state: string;
  readonly missing: boolean;
  readonly state_explanation: string | null;
  readonly resume_on: When | null;
  readonly description: string | null;
  readonly operator_name: string | null;
  readonly observed_at: When;
  readonly previous_state: string | null;
  readonly source_id: string;
}

export interface WeatherRow {
  readonly parameter: string;
  readonly value: number | null;
  readonly quality: number | null;
  readonly status: string;
  readonly observed_at: When | null;
  readonly site_id: number | null;
  readonly site_name: string | null;
  readonly site_role: string | null;
  readonly distance_m: number | null;
  readonly height_diff_m: number | null;
  readonly source_id: string | null;
  readonly available_at: When | null;
}

export interface SourceSpan {
  readonly source_id: string;
  readonly first_at: When | null;
  readonly last_at: When | null;
}

export interface PayloadSpan {
  readonly first_at: When | null;
  readonly last_at: When | null;
  readonly last_processed_at: When | null;
}

/** The most notices one answer lists; the window holds them in planned-time order. */
export const NOTICE_LIMIT = 2_000;

/**
 * Neutral notices are judged at a coarser clock: a neutral row counts as known, and as ended, from the next quarter
 * hour after the sighting, so a client stepping `at` cannot read the minute a message about persons appeared or left.
 */
export const NEUTRAL_CLOCK_MINUTES = 15;

/** The newest payload counts as live when it was folded within this many seconds of its fetch and is this recent. */
export const LIVE_FOLD_S = 600;
export const LIVE_AGE_S = 1_800;

/** The reads behind the signal and weather routes; every read takes `at` and returns nothing known after it; a null `knownBy` reads all. */
export interface SignalStore {
  station(id: string): Promise<StationRow | null>;
  stationPlace(id: string): Promise<StationPlaceRow | null>;
  referenceFeed(stopPlaceId: string, kind: "areas" | "weather"): Promise<number | null>;
  stationWarnings(feed: number, stopPlaceId: string, at: Date): Promise<StationWarningRow[]>;
  warningVersions(ids: readonly string[]): Promise<WarningVersionRow[]>;
  warningTexts(ids: readonly string[], at: Date): Promise<WarningTextRow[]>;
  areaWarnings(
    at: Date,
    land: string | null,
    bbox: readonly [number, number, number, number] | null,
    geometry: boolean,
    limit: number,
  ): Promise<AreaRow[]>;
  warningSpan(at: Date): Promise<SourceSpan[]>;
  stationNotices(eva: number, from: Date, to: Date, at: Date, limit: number): Promise<NoticeRow[]>;
  trainExists(id: string, at: Date): Promise<boolean>;
  trainNotices(id: string, at: Date, limit: number): Promise<NoticeRow[]>;
  trainReach(id: string): Promise<ReachRow[]>;
  trainDayLinked(id: string): Promise<boolean>;
  stationHasNotices(eva: number, at: Date): Promise<boolean>;
  stadaNumber(stopPlaceId: string): Promise<number | null>;
  facilities(stadaNumber: number, at: Date): Promise<FacilityRow[]>;
  payloadSpan(sources: readonly string[], at: Date): Promise<PayloadSpan>;
  weather(
    feed: number,
    stopPlaceId: string,
    hour: Date,
    knownBy: Date | null,
  ): Promise<WeatherRow[]>;
  weatherSpan(
    knownBy: Date | null,
  ): Promise<{ first_at: When | null; last_at: When | null; known_at: When | null }>;
}

/**
 * A source code or HIM category the current cause map (`cause_map_current`, the highest version of each value, 0106)
 * holds as a cause that involves no person. A replaced version never counts: IRIS 13 and 67 were harmless in map
 * version 1 and are neutral from version 2 on (D-103). A code the current map sends to the neutral class is persons
 * whatever the kind of the row.
 */
function harmless(row: string) {
  const code = sql.ref(`${row}.code`);
  const category = sql.ref(`${row}.category`);
  return sql`(
    (${category} IS NULL OR (${category} = ANY(${[...SHOWN_HIM_CATEGORIES]}::text[])
      AND EXISTS (SELECT 1 FROM cause_map_current m JOIN cause_code c ON c.cause_code = m.cause_code
                   WHERE m.scheme = 'iris_him_category' AND m.source_value = ${category}
                     AND NOT c.neutral)))
    AND (${code} IS NULL OR (
      NOT EXISTS (SELECT 1 FROM cause_map_current m JOIN cause_code c ON c.cause_code = m.cause_code
                   WHERE m.scheme = 'iris_code' AND m.source_value = ${code}::text AND c.neutral)
      AND (${sql.ref(`${row}.kind`)} NOT IN ('delay_cause', 'quality') OR EXISTS (
            SELECT 1 FROM cause_map_current m LEFT JOIN cause_code c ON c.cause_code = m.cause_code
             WHERE m.scheme = 'iris_code' AND m.source_value = ${code}::text
               AND NOT coalesce(c.neutral, false))))))`;
}

/** A version whose own cause is persons: the neutral kind, or a code or HIM category the map does not hold. */
function personsVersion(row: string) {
  return sql`(${sql.ref(`${row}.kind`)} = 'neutral' OR NOT ${harmless(row)})`;
}

/**
 * A board row whose own cause is persons. The board view (0106) already judges each row by the current map exactly as
 * `harmless` does and nulls the code and category of a persons row, so only the allow-list of shown HIM categories is
 * added here; the map is not read once per column of every row.
 */
function boardRowPersons(row: string) {
  const category = sql.ref(`${row}.category`);
  return sql`(coalesce(${sql.ref(`${row}.neutral`)}, false)
    OR (${category} IS NOT NULL AND NOT ${category} = ANY(${[...SHOWN_HIM_CATEGORIES]}::text[])))`;
}

/**
 * The notices as the board view gives them, with `persons` decided per message, not per row (rule 1, D-086): a row
 * the view calls neutral or whose own code or HIM category is not mapped to a cause that involves no person (deny by
 * default); a notice key that is a keyed hash (the parser hashes the id of every message that was neutral at the stop
 * in any version, and keeps the hash on the versions after); or any other version of the same message at the same
 * stop, at any time, also after `at`, that is persons. The other versions are found in `train_notice` on its primary
 * key prefix (service day, source, stop key, notice key), so the read stays index-driven.
 * `persons_from` is the first sighting of the message's persons version: the quarter-hour clock of every version of
 * the message counts from it, so an ordinary version is never served and the neutral row never appears before the
 * persons version existed.
 */
const NOTICE_SOURCE = sql`(
  SELECT v.*,
         (v.own_persons OR v.notice_key ~ '^[0-9a-f]{64}$' OR v.persons_seen IS NOT NULL) AS persons,
         coalesce(least(CASE WHEN v.own_persons THEN v.first_observed_at END, v.persons_seen),
                  v.first_observed_at) AS persons_from
    FROM (
      SELECT n.*, ${boardRowPersons("n")} AS own_persons, p.first_observed_at AS persons_seen
        FROM train_notice_board n
        LEFT JOIN LATERAL (
          SELECT x.first_observed_at FROM train_notice x
           WHERE x.service_date = n.service_date AND x.source_id = n.source_id
             AND x.stop_key = n.stop_key AND x.notice_key = n.notice_key
             AND ${personsVersion("x")}
           ORDER BY x.first_observed_at LIMIT 1
        ) p ON true
    ) v) b`;

/** The IRIS start date of the timetable instance `t`: the Berlin date of its departure from its origin. */
const IRIS_START_DATE = sql`(t.origin_departure AT TIME ZONE 'Europe/Berlin')::date`;

/**
 * A link is served from the quarter hour after its `known_at`, the clock of the neutral row, so stepping the read
 * instant cannot find the minute of the answer that settled it (which may be the answer that first carried a message
 * about persons).
 */
function linkServedFrom(knownAt: ReturnType<typeof sql>) {
  const clock = sql`(${NEUTRAL_CLOCK_MINUTES} * interval '1 minute')`;
  return sql`(date_bin(${clock}, ${knownAt}, timestamptz '2000-01-01') + ${clock})`;
}

/**
 * The link of a notice's stop as the link pass stored it (ADR-0015), decided per stop of the train over all its
 * linked rows: an ordinary row takes its own link only; a persons row, whether or not the board view hides its stop
 * key, takes every link of its trip instance and stop index. The link is served only once the latest `known_at` of
 * those rows has passed on the quarter-hour clock, and by stops and times when any of them is.
 */
function linkOf(known: Date) {
  const mine = sql`l.service_date = b.service_date AND l.source_id = b.source_id
       AND l.trip_instance_id = b.trip_instance_id AND l.stop_index = b.stop_index AND l.outcome = 'linked'
       AND (b.persons OR b.stop_key IS NULL OR l.stop_key = b.stop_key)`;
  return sql`LEFT JOIN LATERAL (
    SELECT CASE WHEN ${linkServedFrom(sql`s.known_at`)} <= ${known}::timestamptz THEN s.method END AS method
      FROM (SELECT (SELECT l.method FROM notice_link l WHERE ${mine}
                     ORDER BY l.method = 'train_number', l.stop_key LIMIT 1) AS method,
                   (SELECT l.known_at FROM notice_link l WHERE ${mine}
                     ORDER BY l.known_at DESC LIMIT 1) AS known_at) s
  ) lk ON true`;
}

/**
 * The columns a consumer may read: every field of a persons row but the station, train and planned time is null, and
 * nothing known after `known` is served (the last sighting capped at it, an end only when it lies at or before it, a
 * link only when it was known then).
 */
function noticeColumns(known: Date) {
  return sql`
  b.persons AS neutral, CASE WHEN b.persons THEN NULL ELSE b.cause_code END AS cause_code,
  CASE WHEN b.persons THEN NULL ELSE b.kind END AS kind,
  CASE WHEN b.persons THEN NULL ELSE b.code END AS code,
  CASE WHEN b.persons THEN NULL ELSE b.category END AS category,
  CASE WHEN b.persons THEN NULL ELSE b.priority END AS priority,
  CASE WHEN b.persons THEN NULL ELSE b.valid_from END AS valid_from,
  CASE WHEN b.persons THEN NULL ELSE b.valid_to END AS valid_to,
  CASE WHEN b.persons THEN NULL ELSE b.issued_at END AS issued_at,
  CASE WHEN b.persons THEN NULL ELSE b.detail END AS detail,
  CASE WHEN b.persons THEN NULL ELSE b.notice_key END AS notice_key,
  CASE WHEN b.persons THEN NULL ELSE b.message_count END AS message_count,
  CASE WHEN b.persons THEN NULL ELSE b.first_observed_at END AS first_observed_at,
  CASE WHEN b.persons THEN NULL ELSE least(b.last_observed_at, ${known}::timestamptz) END AS last_observed_at,
  CASE WHEN b.persons OR least(b.deleted_at, b.withdrawn_at, b.superseded_at) > ${known}::timestamptz THEN NULL
       ELSE least(b.deleted_at, b.withdrawn_at, b.superseded_at) END AS ended_at,
  b.station_eva, b.train_category, b.train_number, b.train_line, b.scheduled_at,
  CASE WHEN lk.method IS NULL THEN NULL ELSE b.trip_instance_id END AS trip_instance_id,
  CASE WHEN lk.method IS NULL THEN NULL ELSE b.stop_index END AS stop_index,
  lk.method AS link_method, b.source_id`;
}

/**
 * Known and not ended at `known`; a persons row on the coarse clock, from the quarter hour after the later of its own
 * first sighting and the first sighting of its message's persons version.
 */
function currentAt(known: Date) {
  const clock = sql`(${NEUTRAL_CLOCK_MINUTES} * interval '1 minute')`;
  const coarse = (column: string) =>
    sql`CASE WHEN b.persons THEN date_bin(${clock}, ${sql.ref(`b.${column}`)}, timestamptz '2000-01-01') + ${clock}
             ELSE ${sql.ref(`b.${column}`)} END`;
  const start = sql`CASE WHEN b.persons
                 THEN date_bin(${clock}, greatest(b.first_observed_at, b.persons_from), timestamptz '2000-01-01') + ${clock}
                 ELSE b.first_observed_at END`;
  return sql`${start} <= ${known}
    AND (b.deleted_at IS NULL OR ${coarse("deleted_at")} > ${known})
    AND (b.withdrawn_at IS NULL OR ${coarse("withdrawn_at")} > ${known})
    AND (b.superseded_at IS NULL OR ${coarse("superseded_at")} > ${known})`;
}

const WARNING_VERSION_COLUMNS = sql`
  w.warning_version_id, w.feed, w.source_id, w.display, w.msg_type, w.sender, w.event_code, w.event_groups,
  w.severity, w.urgency, w.certainty, w.sent_at, coalesce(w.onset_at, w.effective_at, w.start_at, w.sent_at) AS valid_from,
  w.expires_at, w.known_at, w.attribution, w.police`;

const NOTICE_ROW_COLUMNS = sql`c.neutral, c.cause_code, c.kind, c.code, c.category, c.priority, c.valid_from,
  c.valid_to, c.issued_at, c.detail, c.notice_key, c.message_count, c.first_observed_at, c.last_observed_at, c.ended_at,
  c.station_eva, c.train_category, c.train_number, c.train_line, c.scheduled_at, c.trip_instance_id, c.stop_index,
  c.link_method, c.source_id`;

/**
 * The notices of `where`, with the persons rows of one station, train and planned time collapsed into one row before
 * the limit, as the serialiser shows them: a cut that counted every persons row would let `truncated` and the number
 * listed tell how many persons messages a train had at a stop (rule 1, D-086). `order` sorts the collapsed rows and may
 * read `c.order_kind` and `c.order_key`, the row's own kind and key, which are never served.
 */
function collapsedNotices(
  known: Date,
  where: ReturnType<typeof sql>,
  order: ReturnType<typeof sql>,
  limit: number,
) {
  return sql<NoticeRow>`
      SELECT ${NOTICE_ROW_COLUMNS}
        FROM (
          SELECT ${noticeColumns(known)}, b.kind AS order_kind, b.notice_key AS order_key,
                 row_number() OVER (
                   PARTITION BY b.persons, b.station_eva, b.train_category, b.train_number, b.train_line,
                                b.scheduled_at, b.source_id
                   ORDER BY b.notice_key) AS persons_rank
            FROM ${NOTICE_SOURCE}
            ${linkOf(known)}
           WHERE ${where}
        ) c
       WHERE NOT c.neutral OR c.persons_rank = 1
       ORDER BY ${order}
       LIMIT ${limit + 1}`;
}

/** The station notices read, as a builder so a test can explain its plan. */
export function stationNoticesQuery(eva: number, from: Date, to: Date, known: Date, limit: number) {
  return collapsedNotices(
    known,
    sql`b.station_eva = ${eva}
         AND b.service_date BETWEEN (${from}::timestamptz - interval '1 day')::date
                                AND (${to}::timestamptz + interval '1 day')::date
         AND b.scheduled_at >= ${from} AND b.scheduled_at < ${to}
         AND ${currentAt(known)}`,
    sql`c.scheduled_at, c.train_number NULLS LAST, c.neutral, c.order_kind, c.order_key`,
    limit,
  );
}

/**
 * The train notices read, returned unexecuted so a test can run it with a small limit: the notices linked to the train,
 * each through a link known at `known`; a persons row only through a link by train number, so a cause that involves
 * persons never stands on a train identified by stops and times alone.
 */
export function trainNoticesQuery(id: string, known: Date, limit: number) {
  return collapsedNotices(
    known,
    sql`b.trip_instance_id = ${id}::uuid
         AND lk.method IS NOT NULL AND (NOT b.persons OR lk.method = 'train_number')
         AND ${currentAt(known)}`,
    sql`c.stop_index, c.scheduled_at, c.neutral, c.order_kind, c.order_key`,
    limit,
  );
}

/** The Kysely reads; every statement runs in a read-only transaction of the pool (`signalsDatabaseOptions`). */
export class DatabaseSignalStore implements SignalStore {
  private readonly db: Kysely<DB>;

  constructor(db: Kysely<DB>) {
    this.db = db;
  }

  async station(id: string): Promise<StationRow | null> {
    const result = await sql<StationRow>`
      SELECT sp.stop_place_id, coalesce(d.name, sp.name) AS name, sp.eva
        FROM stop_place sp
        LEFT JOIN stop_place_display_name d ON d.stop_place_id = sp.stop_place_id
       WHERE sp.stop_place_id = ${id}::uuid`.execute(this.db);
    return result.rows[0] ?? null;
  }

  async stationPlace(id: string): Promise<StationPlaceRow | null> {
    const result = await sql<StationPlaceRow>`
      SELECT ST_Y(sp.geom) AS lat, ST_X(sp.geom) AS lon,
             (SELECT h.height_m FROM stop_place_height h
               WHERE h.stop_place_id = sp.stop_place_id
               ORDER BY h.feed_version_id DESC LIMIT 1) AS height_m
        FROM stop_place sp
       WHERE sp.stop_place_id = ${id}::uuid`.execute(this.db);
    const row = result.rows[0];
    if (!row) return null;
    const number = (value: unknown) =>
      value === null || value === undefined ? null : Number(value);
    return { lat: number(row.lat), lon: number(row.lon), height_m: number(row.height_m) };
  }

  async referenceFeed(stopPlaceId: string, kind: "areas" | "weather"): Promise<number | null> {
    const result =
      kind === "areas"
        ? await sql<{ feed: number | null }>`
            SELECT max(feed_version_id) AS feed FROM area_place WHERE stop_place_id = ${stopPlaceId}::uuid`.execute(
            this.db,
          )
        : await sql<{ feed: number | null }>`
            SELECT max(feed_version_id) AS feed FROM stop_place_weather_site
             WHERE stop_place_id = ${stopPlaceId}::uuid`.execute(this.db);
    return result.rows[0]?.feed ?? null;
  }

  async stationWarnings(feed: number, stopPlaceId: string, at: Date): Promise<StationWarningRow[]> {
    const result = await sql<StationWarningRow>`
      SELECT s.warning_version_id, s.relation, s.area_kind, s.area_id, s.altitude_m, s.ceiling_m, s.height_rule
        FROM stop_place_warnings(${feed}::integer, ${at}::timestamptz, ${at}::timestamptz) s
       WHERE s.stop_place_id = ${stopPlaceId}::uuid`.execute(this.db);
    return result.rows;
  }

  async warningVersions(ids: readonly string[]): Promise<WarningVersionRow[]> {
    if (ids.length === 0) return [];
    const result = await sql<WarningVersionRow>`
      SELECT ${WARNING_VERSION_COLUMNS}
        FROM warning_version w
       WHERE w.warning_version_id = ANY(${[...ids]}::uuid[]) AND NOT w.police
       ORDER BY w.known_at, w.warning_version_id`.execute(this.db);
    return result.rows;
  }

  async warningTexts(ids: readonly string[], at: Date): Promise<WarningTextRow[]> {
    if (ids.length === 0) return [];
    const result = await sql<WarningTextRow>`
      SELECT t.warning_version_id, t.language, t.event, t.headline, t.description, t.instruction, t.sender_name,
             t.web, t.source_line, t.source_updated_at, t.known_at, wt.source_id AS text_source_id
        FROM warning_text_shown t
        JOIN warning_text wt ON wt.warning_version_id = t.warning_version_id AND wt.language = t.language
                            AND wt.known_at = t.known_at
       WHERE t.warning_version_id = ANY(${[...ids]}::uuid[])
         AND t.known_at <= ${at} AND (t.closed_at IS NULL OR t.closed_at > ${at})
       ORDER BY t.warning_version_id, t.language`.execute(this.db);
    return result.rows;
  }

  async areaWarnings(
    at: Date,
    land: string | null,
    bbox: readonly [number, number, number, number] | null,
    geometry: boolean,
    limit: number,
  ): Promise<AreaRow[]> {
    const box = bbox
      ? sql`ST_MakeEnvelope(${bbox[0]}, ${bbox[1]}, ${bbox[2]}, ${bbox[3]}, 4326)`
      : sql`NULL::geometry`;
    const result = await sql<AreaRow>`
      WITH v AS (
        SELECT w.warning_version_id, w.geom, w.source_id
          FROM warning_versions_in_force(${at}::timestamptz, ${at}::timestamptz) w
         WHERE NOT w.police AND w.display <> 'model_only'
           AND w.source_id = ANY(${[...SERVABLE_SOURCE_IDS]}::text[])
      ),
      cells AS (
        SELECT a.area_kind, a.area_id, a.name, a.land_code,
               array_agg(v.warning_version_id ORDER BY v.warning_version_id) AS warning_ids,
               NULL::text AS source_id
          FROM v
          JOIN warning_area wa ON wa.warning_version_id = v.warning_version_id
          JOIN area a ON a.area_kind = wa.area_kind AND a.area_id = wa.area_id
         WHERE (${land}::text IS NULL OR a.land_code = ${land}::text)
           AND (${box} IS NULL OR a.geom && ${box})
         GROUP BY a.area_kind, a.area_id
      ),
      regions AS (
        SELECT 'region'::text AS area_kind, NULL::integer AS area_id, NULL::text AS name, NULL::text AS land_code,
               ARRAY[v.warning_version_id] AS warning_ids, v.source_id
          FROM v
         WHERE v.geom IS NOT NULL
           AND (${box} IS NULL OR v.geom && ${box})
           AND (${land}::text IS NULL OR EXISTS (
                 SELECT 1 FROM area l WHERE l.area_kind = 'land' AND l.land_code = ${land}::text
                    AND ST_Intersects(l.geom, v.geom)))
      ),
      kept AS (
        SELECT u.*, count(*) OVER () AS total
          FROM (SELECT * FROM cells UNION ALL SELECT * FROM regions) u
         ORDER BY u.area_kind, u.area_id NULLS LAST, u.warning_ids
         LIMIT ${limit + 1}
      )
      SELECT k.area_kind, k.area_id, k.name, k.land_code, k.warning_ids, k.source_id, k.total,
             CASE WHEN NOT ${geometry} OR k.total > ${limit} THEN NULL
                  WHEN k.area_kind = 'region' THEN (SELECT ST_AsGeoJSON(v.geom, 5)::json FROM v
                                                      WHERE v.warning_version_id = k.warning_ids[1])
                  ELSE (SELECT ST_AsGeoJSON(a.geom, 5)::json FROM area a
                         WHERE a.area_kind = k.area_kind AND a.area_id = k.area_id AND a.outline_drawable) END
               AS geometry,
             CASE WHEN ${geometry} AND k.total <= ${limit} AND k.area_kind <> 'region'
                  THEN (SELECT a.geometry_credit FROM area a
                         WHERE a.area_kind = k.area_kind AND a.area_id = k.area_id AND a.outline_drawable) END
               AS geometry_credit
        FROM kept k
       ORDER BY k.area_kind, k.area_id NULLS LAST, k.warning_ids`.execute(this.db);
    return result.rows;
  }

  async warningSpan(at: Date): Promise<SourceSpan[]> {
    const result = await sql<SourceSpan>`
      SELECT source_id, min(known_at) AS first_at, max(known_at) AS last_at
        FROM warning_version WHERE NOT police AND known_at <= ${at}
       GROUP BY source_id ORDER BY source_id`.execute(this.db);
    return result.rows;
  }

  async stationNotices(
    eva: number,
    from: Date,
    to: Date,
    at: Date,
    limit: number,
  ): Promise<NoticeRow[]> {
    const result = await stationNoticesQuery(eva, from, to, at, limit).execute(this.db);
    return result.rows;
  }

  /**
   * A train the timetable's instances hold, or one the link pass linked an IRIS stop to (a run no feed folded yet),
   * from the quarter hour after that link was known.
   */
  async trainExists(id: string, at: Date): Promise<boolean> {
    const result = await sql<{ found: boolean }>`
      SELECT (EXISTS (SELECT 1 FROM trip_instance WHERE trip_instance_id = ${id}::uuid)
              OR EXISTS (SELECT 1 FROM notice_link l WHERE l.trip_instance_id = ${id}::uuid AND l.outcome = 'linked'
                            AND ${linkServedFrom(sql`l.known_at`)} <= ${at}::timestamptz))
             AS found`.execute(this.db);
    return result.rows[0]?.found === true;
  }

  /**
   * Whether the link pass read the train's day: a link row of the train, or any link row of its IRIS start date, the
   * Berlin date of its departure from its origin (a run that leaves after midnight starts on the next day for IRIS).
   */
  async trainDayLinked(id: string): Promise<boolean> {
    const result = await sql<{ found: boolean }>`
      SELECT (EXISTS (SELECT 1 FROM notice_link l WHERE l.trip_instance_id = ${id}::uuid)
              OR EXISTS (SELECT 1 FROM trip_instance t
                           JOIN notice_link l ON l.source_id = 'db-iris' AND l.service_date = ${IRIS_START_DATE}
                          WHERE t.trip_instance_id = ${id}::uuid)) AS found`.execute(this.db);
    return result.rows[0]?.found === true;
  }

  async trainNotices(id: string, at: Date, limit: number): Promise<NoticeRow[]> {
    const result = await trainNoticesQuery(id, at, limit).execute(this.db);
    return result.rows;
  }

  /** The stored linked share of the train's day: the IRIS start date of its links, else of its departure. */
  async trainReach(id: string): Promise<ReachRow[]> {
    const result = await sql<ReachRow>`
      WITH d AS (
        SELECT coalesce(
          (SELECT l.service_date FROM notice_link l WHERE l.trip_instance_id = ${id}::uuid AND l.outcome = 'linked'
            ORDER BY l.service_date LIMIT 1),
          (SELECT ${IRIS_START_DATE} FROM trip_instance t WHERE t.trip_instance_id = ${id}::uuid)) AS service_date
      )
      SELECT r.service_date::text AS service_date, r.train_class, r.notices, r.by_train_number,
             r.by_stops_and_times, r.contested, r.unplaced, r.unmatched, r.not_read, r.computed_at
        FROM notice_link_reach r JOIN d ON r.service_date = d.service_date
       WHERE r.source_id = 'db-iris'
         AND EXISTS (SELECT 1 FROM notice_link l WHERE l.service_date = r.service_date AND l.source_id = r.source_id)
       ORDER BY r.train_class`.execute(this.db);
    return result.rows;
  }

  async stationHasNotices(eva: number, at: Date): Promise<boolean> {
    const result = await sql<{ found: boolean }>`
      SELECT EXISTS (
        SELECT 1 FROM train_notice_statistic s
         WHERE s.station_eva = ${eva}
           AND s.service_date BETWEEN (${at}::timestamptz - interval '7 days')::date
                                  AND (${at}::timestamptz + interval '1 day')::date
           AND s.first_observed_at <= ${at}
      ) AS found`.execute(this.db);
    return result.rows[0]?.found === true;
  }

  async stadaNumber(stopPlaceId: string): Promise<number | null> {
    const result = await sql<{ stada_number: number | null }>`
      SELECT t.stada_number FROM station_tier t
       WHERE (t.station_id = ${stopPlaceId}::uuid OR ${stopPlaceId}::uuid = ANY(t.member_ids))
         AND t.stada_number IS NOT NULL
       ORDER BY t.feed_version_id DESC LIMIT 1`.execute(this.db);
    return result.rows[0]?.stada_number ?? null;
  }

  async facilities(stadaNumber: number, at: Date): Promise<FacilityRow[]> {
    const result = await sql<FacilityRow>`
      SELECT DISTINCT ON (f.equipment_number)
             f.equipment_number, f.type, f.state, f.missing, f.state_explanation, f.resume_on, f.description,
             f.operator_name, f.observed_at, f.previous_state, f.source_id
        FROM facility_state f
       WHERE f.station_number = ${stadaNumber} AND f.observed_at <= ${at}
       ORDER BY f.equipment_number, f.observed_at DESC`.execute(this.db);
    return result.rows;
  }

  async payloadSpan(sources: readonly string[], at: Date): Promise<PayloadSpan> {
    const exact = sources.filter((source) => !source.endsWith("%"));
    const prefixes = sources.filter((source) => source.endsWith("%"));
    const result = await sql<PayloadSpan>`
      WITH s AS (
        SELECT source_id FROM source
         WHERE source_id = ANY(${exact}::text[]) OR source_id LIKE ANY(${prefixes}::text[])
      ),
      ends AS (
        SELECT f.observed_at AS first_at, l.observed_at AS last_at, l.processed_at
          FROM s
          CROSS JOIN LATERAL (
            SELECT p.observed_at FROM signal_payload p
             WHERE p.source_id = s.source_id AND p.observed_at <= ${at}
             ORDER BY p.observed_at LIMIT 1
          ) f
          CROSS JOIN LATERAL (
            SELECT p.observed_at, p.processed_at FROM signal_payload p
             WHERE p.source_id = s.source_id AND p.observed_at <= ${at}
             ORDER BY p.observed_at DESC LIMIT 1
          ) l
      )
      SELECT (SELECT min(first_at) FROM ends) AS first_at,
             (SELECT max(last_at) FROM ends) AS last_at,
             (SELECT processed_at FROM ends ORDER BY last_at DESC LIMIT 1) AS last_processed_at`.execute(
      this.db,
    );
    return result.rows[0] ?? { first_at: null, last_at: null, last_processed_at: null };
  }

  async weather(
    feed: number,
    stopPlaceId: string,
    hour: Date,
    knownBy: Date | null,
  ): Promise<WeatherRow[]> {
    const result = await sql<WeatherRow>`
      SELECT parameter, value, quality, status, observed_at, site_id, site_name, site_role, distance_m,
             height_diff_m, source_id, available_at
        FROM weather_at_stop_place(${feed}::integer, ${stopPlaceId}::uuid, ${hour}::timestamptz, ${knownBy}::timestamptz)`.execute(
      this.db,
    );
    return result.rows;
  }

  async weatherSpan(knownBy: Date | null) {
    const result = await sql<{
      first_at: When | null;
      last_at: When | null;
      known_at: When | null;
    }>`
      SELECT min(first_at) AS first_at, max(last_at) AS last_at, max(greatest(produced_at, fetched_at)) AS known_at
        FROM weather_obs_file 
         WHERE ${knownBy}::timestamptz IS NULL OR greatest(produced_at, fetched_at) <= ${knownBy}::timestamptz`.execute(
      this.db,
    );
    return result.rows[0] ?? { first_at: null, last_at: null, known_at: null };
  }
}
