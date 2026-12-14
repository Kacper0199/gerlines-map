import type { DB } from "@gerlines/db";
import type { StationTier, WarningLevel } from "@gerlines/schema/map-data";
import { type Kysely, sql } from "kysely";

/** Weather warnings of the DWD: the feed of `warning_version` the map draws. */
export const WARNING_FEED = "dwd_cap";
const WARNING_SOURCE = "dwd-cap-warnings";
/** Outline tolerance in degrees, about 130 m: a pixel and a half at zoom 10. */
const OUTLINE_TOLERANCE = 0.0018;
const OUTLINE_DECIMALS = 4;
/** How far back the newest weather hour may lie. */
export const WEATHER_MAX_AGE_H = 3;

export interface StationTierRow {
  readonly station_id: string;
  readonly name: string;
  readonly lon: number;
  readonly lat: number;
  readonly trains: number;
  readonly german: boolean;
}

export interface SourceRow {
  readonly source_id: string;
  readonly name: string;
  readonly licence: string;
  readonly licence_url: string | null;
  readonly attribution: string | null;
}

export interface TierVersion {
  readonly feed_version_id: number;
  readonly service_date: string;
}

export interface WarningAreaRow {
  readonly warning_version_id: string;
  readonly level: WarningLevel;
  readonly low_m: number | null;
  readonly high_m: number | null;
  readonly area: string | null;
}

export interface LevelAreaRow {
  readonly level: WarningLevel;
  readonly area: string | null;
  readonly cells_not_drawn: number;
}

export interface WeatherSiteRow {
  readonly site_id: number;
  readonly name: string;
  readonly lon: number;
  readonly lat: number;
  readonly height_m: number;
  readonly temperature_c: number | null;
  readonly gust_m_s: number | null;
  readonly precipitation_mm: number | null;
}

/**
 * The cells the warnings in force at `at` name, as drawn: a municipality cell whose own outline may be drawn, else
 * the outline of its county when the warning names every cell of that county (Berlin, Hamburg and Köln are only
 * warned in districts whose outlines carry other licences, D-084).
 */
function drawnCells(at: Date) {
  return sql`
    v AS (
      SELECT w.warning_version_id,
             CASE w.severity WHEN 'Minor' THEN 1 WHEN 'Moderate' THEN 2 WHEN 'Severe' THEN 3 WHEN 'Extreme' THEN 4 END
               AS level
        FROM warning_versions_in_force(${at}::timestamptz, ${at}::timestamptz) w
       WHERE w.feed = ${WARNING_FEED} AND w.source_id = ${WARNING_SOURCE} AND w.display = 'show' AND NOT w.police
         AND w.severity IN ('Minor', 'Moderate', 'Severe', 'Extreme')
    ),
    cell AS (
      SELECT v.warning_version_id, v.level, a.area_kind, a.area_id, a.county_id, a.outline_drawable,
             wa.altitude_ft, wa.ceiling_ft
        FROM v
        JOIN warning_area wa ON wa.warning_version_id = v.warning_version_id
        JOIN area a ON a.area_kind = wa.area_kind AND a.area_id = wa.area_id
    ),
    county AS (
      SELECT county_id, count(*) AS cells, ('1' || county_id || '000')::integer AS area_id
        FROM area
       WHERE area_kind = 'municipality' AND county_id IN (
               SELECT county_id FROM area WHERE area_kind = 'municipality' AND NOT outline_drawable
             )
       GROUP BY county_id
    ),
    whole AS (
      SELECT c.warning_version_id, c.level, c.county_id
        FROM cell c
        JOIN county k ON k.county_id = c.county_id
        JOIN area o ON o.area_kind = 'county' AND o.area_id = k.area_id AND o.outline_drawable
       WHERE c.area_kind = 'municipality'
       GROUP BY c.warning_version_id, c.level, c.county_id, k.cells
      HAVING count(*) = k.cells
    ),
    drawn AS (
      SELECT DISTINCT c.warning_version_id, c.level, c.area_kind, c.area_id
        FROM cell c
        LEFT JOIN whole w ON w.warning_version_id = c.warning_version_id AND w.county_id = c.county_id
       WHERE c.outline_drawable AND w.county_id IS NULL
      UNION ALL
      SELECT w.warning_version_id, w.level, 'county', ('1' || w.county_id || '000')::integer FROM whole w
    )`;
}

/**
 * One simplified outline per group of `merged` rows. Cells of one kind share their borders to the vertex, so a
 * coverage union merges them quickly; the borders of different kinds do not match and need a full union.
 */
const OUTLINE = sql`ST_AsGeoJSON(
    ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SimplifyPreserveTopology(
      ST_Union(geom), ${OUTLINE_TOLERANCE}::float8)), 3)), ${OUTLINE_DECIMALS}::integer)`;

export class MapDataStore {
  private readonly db: Kysely<DB>;

  constructor(db: Kysely<DB>) {
    this.db = db;
  }

  /** The timetable version with tiers that holds at `at`: the newest one published by then, else the oldest one held. */
  async tierVersion(at: Date): Promise<TierVersion | null> {
    const { rows } = await sql<TierVersion>`
      SELECT f.feed_version_id, min(t.service_date)::text AS service_date
        FROM feed_version f
        JOIN station_tier t USING (feed_version_id)
       GROUP BY f.feed_version_id, f.published_on
       ORDER BY f.published_on > (${at}::timestamptz AT TIME ZONE 'Europe/Berlin')::date,
                abs(f.published_on - (${at}::timestamptz AT TIME ZONE 'Europe/Berlin')::date)
       LIMIT 1`.execute(this.db);
    return rows[0] ?? null;
  }

  async stations(feedVersionId: number, tier: StationTier): Promise<StationTierRow[]> {
    const { rows } = await sql<StationTierRow>`
      SELECT t.station_id, t.name, round(ST_X(t.geom)::numeric, 5)::float8 AS lon,
             round(ST_Y(t.geom)::numeric, 5)::float8 AS lat, t.trains,
             coalesce(p.country_code = 'DE' OR t.land_code <> 'foreign', false) AS german
        FROM station_tier t
        JOIN stop_place p ON p.stop_place_id = t.station_id
       WHERE t.feed_version_id = ${feedVersionId} AND t.tier = ${tier}
       ORDER BY t.long_distance > 0 DESC, t.trains DESC, t.station_id`.execute(this.db);
    return rows;
  }

  async warningAreas(at: Date): Promise<WarningAreaRow[]> {
    const { rows } = await sql<WarningAreaRow>`
      WITH ${drawnCells(at)},
      limits AS (
        SELECT warning_version_id, min(level)::integer AS level,
               min(coalesce(altitude_ft, 0)) * 0.3048 AS low_m, max(coalesce(ceiling_ft, 99999)) * 0.3048 AS high_m
          FROM cell GROUP BY warning_version_id
      ),
      parts AS (
        SELECT d.warning_version_id, ST_CoverageUnion(a.geom) AS geom
          FROM drawn d JOIN area a ON a.area_kind = d.area_kind AND a.area_id = d.area_id
         GROUP BY d.warning_version_id, d.area_kind
      ),
      merged AS (SELECT warning_version_id, ${OUTLINE} AS area FROM parts GROUP BY warning_version_id)
      SELECT l.warning_version_id, l.level,
             CASE WHEN l.low_m > 0 THEN round(l.low_m)::integer END AS low_m,
             CASE WHEN l.high_m < 3000 THEN round(l.high_m)::integer END AS high_m,
             m.area
        FROM limits l LEFT JOIN merged m USING (warning_version_id)`.execute(this.db);
    return rows;
  }

  async levelAreas(at: Date): Promise<LevelAreaRow[]> {
    const { rows } = await sql<LevelAreaRow>`
      WITH ${drawnCells(at)},
      shown AS (SELECT DISTINCT level, area_kind, area_id FROM drawn),
      parts AS (
        SELECT s.level, ST_CoverageUnion(a.geom) AS geom
          FROM shown s JOIN area a ON a.area_kind = s.area_kind AND a.area_id = s.area_id
         GROUP BY s.level, s.area_kind
      ),
      merged AS (SELECT level, ${OUTLINE} AS area FROM parts GROUP BY level),
      hidden AS (
        SELECT c.level, count(DISTINCT c.area_id) AS cells
          FROM cell c
         WHERE NOT c.outline_drawable AND NOT EXISTS (
                 SELECT 1 FROM whole w WHERE w.level = c.level AND w.county_id = c.county_id)
         GROUP BY c.level
      )
      SELECT l.level, m.area, coalesce(h.cells, 0)::integer AS cells_not_drawn
        FROM (SELECT DISTINCT level FROM cell) l
        LEFT JOIN merged m USING (level)
        LEFT JOIN hidden h USING (level)
       ORDER BY l.level`.execute(this.db);
    return rows;
  }

  async weatherHour(at: Date): Promise<Date | null> {
    const { rows } = await sql<{ hour: Date | null }>`
      SELECT max(obs_hour) AS hour FROM weather_obs_hour
       WHERE obs_hour <= ${at}::timestamptz
         AND obs_hour > ${at}::timestamptz - make_interval(hours => ${WEATHER_MAX_AGE_H}::integer)`.execute(
      this.db,
    );
    return rows[0]?.hour ?? null;
  }

  /**
   * Every site with a value for the hour. A temperature more than 8 K or a gust more than 30 m/s above or below both
   * neighbouring hours is left out: the first step of the suspect rule of `weather_at_stop_place`, which judges longer
   * stretches per stop place.
   */
  async weatherSites(hour: Date): Promise<WeatherSiteRow[]> {
    const { rows } = await sql<WeatherSiteRow>`
      WITH near AS (
        SELECT site_id, obs_hour, precipitation_mm, temperature_c, gust_m_s,
               lag(temperature_c) OVER w AS t_before, lead(temperature_c) OVER w AS t_after,
               lag(gust_m_s) OVER w AS g_before, lead(gust_m_s) OVER w AS g_after
          FROM weather_obs_hour
         WHERE obs_hour BETWEEN ${hour}::timestamptz - interval '1 hour' AND ${hour}::timestamptz + interval '1 hour'
        WINDOW w AS (PARTITION BY site_id ORDER BY obs_hour)
      )
      SELECT s.site_id, s.name, round(ST_X(s.geom)::numeric, 4)::float8 AS lon,
             round(ST_Y(s.geom)::numeric, 4)::float8 AS lat, round(s.height_m)::integer AS height_m,
             CASE WHEN (n.temperature_c - n.t_before) * (n.temperature_c - n.t_after) > 0
                   AND least(abs(n.temperature_c - n.t_before), abs(n.temperature_c - n.t_after)) > 8
                  THEN NULL ELSE round(n.temperature_c::numeric, 1)::float8 END AS temperature_c,
             CASE WHEN (n.gust_m_s - n.g_before) * (n.gust_m_s - n.g_after) > 0
                   AND least(abs(n.gust_m_s - n.g_before), abs(n.gust_m_s - n.g_after)) > 30
                  THEN NULL ELSE round(n.gust_m_s::numeric, 1)::float8 END AS gust_m_s,
             round(n.precipitation_mm::numeric, 1)::float8 AS precipitation_mm
        FROM near n
        JOIN weather_site s USING (site_id)
       WHERE n.obs_hour = ${hour}::timestamptz
         AND num_nonnulls(n.temperature_c, n.gust_m_s, n.precipitation_mm) > 0
       ORDER BY s.site_id`.execute(this.db);
    return rows;
  }

  async stationSources(feedVersionId: number): Promise<SourceRow[]> {
    const { rows } = await sql<SourceRow>`
      SELECT DISTINCT s.source_id, s.name, s.licence, s.licence_url, s.attribution
        FROM source s
       WHERE s.source_id = (SELECT source_id FROM feed_version WHERE feed_version_id = ${feedVersionId})
          OR s.source_id IN (SELECT decided_source_id FROM station_tier WHERE feed_version_id = ${feedVersionId})
       ORDER BY s.source_id`.execute(this.db);
    return rows;
  }
}
