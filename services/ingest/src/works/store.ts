import { createHash, createHmac } from "node:crypto";
import type { DB } from "@gerlines/db";
import { type Kysely, sql } from "kysely";
import { keyFingerprint } from "../signals/iris-notices.ts";
import {
  parseStreckenDisruptions,
  parseStreckenWorks,
  parseVrrNotices,
  type TrackAnswer,
  type TrackNotice,
} from "./parse.ts";
import { type WorksSourceId, worksSources } from "./sources.ts";

const PRODUCER = "works.parse@1";

const PARSERS: Readonly<Record<WorksSourceId, (payload: unknown) => TrackAnswer>> = {
  "strecken-info-disruptions": parseStreckenDisruptions,
  "strecken-info-works": parseStreckenWorks,
  "vrr-efa-notices": parseVrrNotices,
};

export interface WorksReading {
  readonly source: WorksSourceId;
  readonly observedAt: string;
  readonly payload: Buffer;
}

export interface WorksCounts {
  kept: number;
  withheld: number;
  unreadable: number;
}

function noticeId(source: string, hash: string, notice: TrackNotice): string {
  const { key: _key, ...content } = notice;
  const hex = createHash("sha256")
    .update(JSON.stringify([source, hash, content]))
    .digest("hex");
  const variant = ((Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16);
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `${variant}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

function multiPoint(points: TrackNotice["points"]): string | null {
  return points.length === 0
    ? null
    : JSON.stringify({ type: "MultiPoint", coordinates: points.map((point) => [...point]) });
}

/** A database keeps one notice key: under another one a withheld message would no longer be recognised. */
async function requireSameKey(db: Kysely<DB>, fingerprint: string): Promise<void> {
  const { rows } = await sql`
    SELECT 1 FROM track_reading WHERE key_fingerprint <> ${fingerprint} LIMIT 1`.execute(db);
  if (rows.length > 0) throw new Error("track_reading was written with another SIGNALS_NOTICE_KEY");
}

/**
 * Writes one recorded answer. Reading it again changes nothing. A message withheld once loses every stored version,
 * and the view hides versions that come after.
 */
export async function writeReading(
  db: Kysely<DB>,
  reading: WorksReading,
  noticeKey: Buffer,
): Promise<WorksCounts> {
  const { source, observedAt, payload } = reading;
  const answer = PARSERS[source](JSON.parse(payload.toString("utf8")));
  const hash = (key: string) =>
    createHmac("sha256", noticeKey).update(`${source}\n${key}`).digest("hex");
  const fingerprint = keyFingerprint(noticeKey);
  const metadata = worksSources().find(({ id }) => id === source)?.metadata;
  if (!metadata) throw new Error(`no works source ${source}`);
  const withheld = [...new Set(answer.withheld.map(hash))];
  const hidden = new Set(withheld);
  const rows = [
    ...new Map(
      answer.notices
        .map((notice) => ({ notice, hash: hash(notice.key) }))
        .filter((row) => !hidden.has(row.hash))
        .map((row) => [noticeId(source, row.hash, row.notice), row] as const),
    ),
  ].map(([id, row]) => ({
    id,
    message_hash: row.hash,
    kind: row.notice.kind,
    category: row.notice.category,
    term: row.notice.term,
    effects: row.notice.effects,
    severe: row.notice.severe,
    starts_at: row.notice.startsAt,
    ends_at: row.notice.endsAt,
    windows: row.notice.windows,
    sections: row.notice.sections,
    stop_dhids: row.notice.stopDhids,
    points: multiPoint(row.notice.points),
  }));
  await db.transaction().execute(async (tx) => {
    await requireSameKey(tx, fingerprint);
    await sql`
      INSERT INTO source (source_id, name, homepage_url, licence, licence_url, attribution)
      VALUES (${source}, ${metadata.name}, ${metadata.homepageUrl}, ${metadata.licence}, ${metadata.licenceUrl},
              ${metadata.attribution})
      ON CONFLICT (source_id) DO NOTHING`.execute(tx);
    await sql`
      INSERT INTO track_reading (source_id, observed_at, sha256, key_fingerprint, producer)
      VALUES (${source}, ${observedAt}::timestamptz, ${createHash("sha256").update(payload).digest("hex")},
              ${fingerprint}, ${PRODUCER})
      ON CONFLICT DO NOTHING`.execute(tx);
    await sql`
      INSERT INTO track_withheld (source_id, message_hash)
      SELECT ${source}, unnest(${withheld}::text[]) ON CONFLICT DO NOTHING`.execute(tx);
    await sql`
      DELETE FROM track_notice
       WHERE source_id = ${source} AND message_hash = ANY(${withheld}::text[])`.execute(tx);
    await sql`
      INSERT INTO track_place (ril100, name, geom)
      SELECT p.ril100, p.name, ST_SetSRID(ST_MakePoint(p.lon, p.lat), 4326)
        FROM jsonb_to_recordset(${JSON.stringify(answer.places)}::jsonb)
             AS p(ril100 text, name text, lon float8, lat float8)
      ON CONFLICT DO NOTHING`.execute(tx);
    await sql`
      INSERT INTO track_notice (track_notice_id, source_id, message_hash, kind, category, term, effects, severe,
                                starts_at, ends_at, windows, sections, stop_dhids, points)
      SELECT n.id, ${source}, n.message_hash, n.kind, n.category, n.term, n.effects, n.severe, n.starts_at, n.ends_at,
             n.windows, n.sections, n.stop_dhids, ST_SetSRID(ST_GeomFromGeoJSON(n.points), 4326)
        FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
             AS n(id uuid, message_hash text, kind text, category text, term text, effects text[], severe boolean,
                  starts_at timestamptz, ends_at timestamptz, windows jsonb, sections jsonb, stop_dhids text[],
                  points text)
      ON CONFLICT DO NOTHING`.execute(tx);
    await sql`
      INSERT INTO track_sighting (source_id, observed_at, track_notice_id)
      SELECT ${source}, ${observedAt}::timestamptz, unnest(${rows.map(({ id }) => id)}::uuid[])
      ON CONFLICT DO NOTHING`.execute(tx);
  });
  return { kept: rows.length, withheld: withheld.length, unreadable: answer.unreadable };
}

/** How far an operating point may lie from the shape that joins it to the other end of its section. */
const SNAP_DEGREES = 0.006;
/** A cut longer than this many times the straight distance is a detour, not the section. */
const MAX_DETOUR = 1.8;
/** Shapes measured per section, the shortest first: at a hub hundreds of longer ones run the same way. */
const CANDIDATES = 12;

/** Cuts the line of every section that has none yet from the shortest matched shape near both ends. */
export async function locateSections(db: Kysely<DB>): Promise<{ pairs: number; located: number }> {
  const { rows: pairs } = await sql<{ from_ril100: string; to_ril100: string }>`
    SELECT DISTINCT s->>'from' AS from_ril100, s->>'to' AS to_ril100
      FROM track_notice n CROSS JOIN LATERAL jsonb_array_elements(n.sections) s
      JOIN track_place a ON a.ril100 = s->>'from'
      JOIN track_place b ON b.ril100 = s->>'to'
     WHERE s->>'from' <> s->>'to' AND NOT EXISTS (
       SELECT 1 FROM track_section t WHERE t.from_ril100 = s->>'from' AND t.to_ril100 = s->>'to')`.execute(
    db,
  );
  let located = 0;
  for (const pair of pairs) {
    const result = await sql`
      INSERT INTO track_section (from_ril100, to_ril100, geom, shape_hash)
      SELECT ${pair.from_ril100}, ${pair.to_ril100}, c.cut, c.shape_hash
        FROM track_place a, track_place b, LATERAL (
          SELECT p.shape_hash,
                 ST_SimplifyPreserveTopology(ST_LineSubstring(l.line, least(f.a, f.b), greatest(f.a, f.b)), 0.0001)
                   AS cut
            FROM (
              SELECT c.shape_hash, c.geom, c.length_m FROM shape_pattern c
               WHERE c.method <> 'straight' AND c.qa_status <> 'fail'
                 AND ST_DWithin(c.geom, a.geom, ${SNAP_DEGREES}) AND ST_DWithin(c.geom, b.geom, ${SNAP_DEGREES})
               ORDER BY c.length_m, c.shape_hash LIMIT ${CANDIDATES}
            ) p
           CROSS JOIN LATERAL (SELECT ST_Force2D(p.geom) AS line) l
           CROSS JOIN LATERAL (
             SELECT ST_LineLocatePoint(l.line, a.geom) AS a, ST_LineLocatePoint(l.line, b.geom) AS b) f
           WHERE f.a <> f.b
             AND abs(f.a - f.b) * p.length_m <= ${MAX_DETOUR} * ST_DistanceSphere(a.geom, b.geom) + 500
           ORDER BY abs(f.a - f.b) * p.length_m, p.shape_hash
           LIMIT 1
        ) c
       WHERE a.ril100 = ${pair.from_ril100} AND b.ril100 = ${pair.to_ril100}
         AND ST_GeometryType(c.cut) = 'ST_LineString'
      ON CONFLICT DO NOTHING`.execute(db);
    located += Number(result.numAffectedRows ?? 0);
  }
  return { pairs: pairs.length, located };
}
