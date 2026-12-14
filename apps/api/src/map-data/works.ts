import type { DB } from "@gerlines/db";
import type { MapWork, MapWorks, TrackWindow } from "@gerlines/schema/map-data";
import { type Kysely, sql } from "kysely";
import { monotonicNow } from "../monotonic.ts";
import { sourceBlock } from "../signals/sources.ts";
import { recent } from "./recent.ts";
import { windowOpen } from "./track-window.ts";

const MINUTE = 60_000;

/** How long an answer of a source speaks for the time after it: a little over the pace it is asked at. */
export const WORKS_SOURCES: Readonly<Record<string, number>> = {
  "strecken-info-works": 25 * 60 * MINUTE,
  "strecken-info-disruptions": 25 * MINUTE,
  "vrr-efa-notices": 25 * MINUTE,
};

export interface TrackReadingRow {
  readonly source_id: string;
  readonly observed_at: Date;
}

export interface TrackNoticeRow {
  readonly id: string;
  readonly source_id: string;
  readonly kind: MapWork["kind"];
  readonly category: MapWork["category"];
  readonly term: string | null;
  readonly effects: MapWork["effects"];
  readonly severe: boolean;
  readonly starts_at: Date | null;
  readonly ends_at: Date | null;
  readonly windows: TrackWindow[];
  readonly lines: number[] | null;
  readonly from_name: string | null;
  readonly to_name: string | null;
  readonly geometry: string | null;
}

export class WorksStore {
  private readonly db: Kysely<DB>;

  constructor(db: Kysely<DB>) {
    this.db = db;
  }

  /** The newest answer of each source at or before `at`, however old; none on a database without the tables. */
  async readings(at: Date): Promise<TrackReadingRow[]> {
    const { rows: held } = await sql<{ built: boolean }>`
      SELECT to_regclass('track_reading') IS NOT NULL AS built`.execute(this.db);
    if (!held[0]?.built) return [];
    const { rows } = await sql<TrackReadingRow>`
      SELECT source_id, max(observed_at) AS observed_at
        FROM track_reading WHERE observed_at <= ${at}::timestamptz GROUP BY source_id`.execute(
      this.db,
    );
    return rows;
  }

  /** What one answer carried and its period covers at `at`: the matched line of each section, else its points. */
  async notices(reading: TrackReadingRow, at: Date): Promise<TrackNoticeRow[]> {
    const { rows } = await sql<TrackNoticeRow>`
      WITH n AS MATERIALIZED (
        SELECT * FROM track_notice_shown
         WHERE source_id = ${reading.source_id} AND observed_at = ${reading.observed_at}::timestamptz
           AND (starts_at IS NULL OR starts_at <= ${at}::timestamptz)
           AND (ends_at IS NULL OR ends_at > ${at}::timestamptz)
      ),
      e AS MATERIALIZED (
        SELECT n.track_notice_id, x.n, x.value->>'from' AS from_ril100, x.value->>'to' AS to_ril100,
               (x.value->>'line')::integer AS line
          FROM n CROSS JOIN LATERAL jsonb_array_elements(n.sections) WITH ORDINALITY AS x(value, n)
      ),
      s AS (
        SELECT e.track_notice_id, array_agg(DISTINCT e.line) FILTER (WHERE e.line IS NOT NULL) AS lines,
               (array_agg(a.name ORDER BY e.n))[1] AS from_name, (array_agg(b.name ORDER BY e.n))[1] AS to_name,
               ST_Collect(t.geom) AS cuts,
               ST_Collect(array_remove(array_agg(a.geom) || array_agg(b.geom), NULL)) AS ends
          FROM e
          LEFT JOIN track_place a ON a.ril100 = e.from_ril100
          LEFT JOIN track_place b ON b.ril100 = e.to_ril100
          LEFT JOIN track_section t ON t.from_ril100 = e.from_ril100 AND t.to_ril100 = e.to_ril100
         GROUP BY e.track_notice_id
      )
      SELECT n.track_notice_id AS id, n.source_id, n.kind, n.category, n.term, n.effects, n.severe, n.starts_at,
             n.ends_at, n.windows, s.lines, s.from_name, s.to_name,
             ST_AsGeoJSON(coalesce(
               ST_Multi(s.cuts), ST_Multi(n.points), ST_Multi(s.ends),
               CASE WHEN cardinality(n.stop_dhids) > 0 THEN (
                 SELECT ST_Multi(ST_Collect(p.geom)) FROM stop_place p
                  WHERE p.dhid = ANY(n.stop_dhids) OR p.ifopt = ANY(n.stop_dhids)) END
             ), 5) AS geometry
        FROM n LEFT JOIN s USING (track_notice_id)
       ORDER BY n.severe, n.track_notice_id`.execute(this.db);
    return rows;
  }
}

const iso = (value: Date | null): string | null => value?.toISOString() ?? null;

function serialise(row: TrackNoticeRow): MapWork | null {
  if (row.geometry === null) return null;
  return {
    id: row.id,
    sourceId: row.source_id,
    kind: row.kind,
    category: row.category,
    term: row.term,
    effects: row.effects,
    severe: row.severe,
    lines: row.lines ?? [],
    from: row.from_name,
    to: row.to_name,
    startsAt: iso(row.starts_at),
    endsAt: iso(row.ends_at),
    windows: row.windows,
    geometry: JSON.parse(row.geometry) as MapWork["geometry"],
  };
}

/**
 * Works and disruptions on the track at an instant, from the newest answers recorded at or before it. An answer too old
 * for its source is not read, so an instant nothing was recorded for has no notices and says so.
 */
export class WorksService {
  private readonly store: Pick<WorksStore, "readings" | "notices">;
  private readonly held;

  constructor(store: Pick<WorksStore, "readings" | "notices">, now: () => number = monotonicNow) {
    this.store = store;
    this.held = recent<MapWorks>({ size: 24, ttlMs: MINUTE, now });
  }

  works(instant: Date): Promise<MapWorks> {
    const at = new Date(Math.floor(instant.getTime() / MINUTE) * MINUTE);
    return this.held(at.toISOString(), () => this.read(at));
  }

  private async read(at: Date): Promise<MapWorks> {
    const fresh = (await this.store.readings(at)).filter(
      ({ source_id, observed_at }) =>
        at.getTime() - observed_at.getTime() <= (WORKS_SOURCES[source_id] ?? -1),
    );
    const rows = (
      await Promise.all(fresh.map((reading) => this.store.notices(reading, at)))
    ).flat();
    const open = rows.filter((row) => windowOpen(row.windows, at));
    const notices = open.flatMap((row) => serialise(row) ?? []);
    const recorded = new Map(fresh.map((row) => [row.source_id, row.observed_at.toISOString()]));
    return {
      at: at.toISOString(),
      notices,
      notPlaced: open.length - notices.length,
      sources: [...recorded].flatMap(([id, observedAt]) => sourceBlock(id, observedAt) ?? []),
      worksRecordedAt: recorded.get("strecken-info-works") ?? null,
      disruptionsRecordedAt: recorded.get("strecken-info-disruptions") ?? null,
      covered: recorded.has("strecken-info-works") || recorded.has("strecken-info-disruptions"),
    };
  }
}
