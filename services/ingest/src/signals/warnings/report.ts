import type { DB } from "@gerlines/db";
import { type Kysely, type RawBuilder, sql } from "kysely";
import { WARNING_PRODUCER } from "./model.ts";

type Counts = Record<string, number>;

const asCounts = (rows: readonly { key: string; n: number }[]): Counts =>
  Object.fromEntries(rows.map((row) => [row.key, Number(row.n)]));

export interface MissingHead {
  readonly feed: string;
  readonly messageId: string;
  readonly referencedBy: string;
  /** The sent time the reference states for the missing message. */
  readonly sent: string | null;
  /** Whether that time lies before the first payload of the source in this database. */
  readonly beforeRecording: boolean | null;
}

export interface WarningsReport {
  readonly window: { readonly from: string; readonly to: string };
  readonly payloads: Counts;
  readonly payloadErrors: number;
  readonly versionsByFeed: Counts;
  readonly versionsByMessageType: Counts;
  readonly versionsBySeverity: Counts;
  readonly versionsByEvent: Counts;
  readonly closedByReason: Counts;
  readonly seenAfterClosure: number;
  /** Versions of the window that left and came back, with the closings that became gaps. */
  readonly gaps: number;
  /** Payloads refused as implausible snapshots in the window. */
  readonly implausibleSnapshots: number;
  readonly dwdLanguages: Counts;
  readonly chains: {
    readonly referencing: number;
    readonly references: number;
    readonly resolved: number;
    readonly missing: readonly MissingHead[];
  };
  readonly cells: {
    readonly distinct: number;
    readonly links: number;
    readonly resolved: number;
    readonly byKind: Counts;
    readonly unresolved: readonly string[];
  };
  readonly police: { readonly versions: number; readonly texts: number };
  readonly bytes: Counts;
  readonly fingerprints: Readonly<Record<string, string>>;
}

/** Row digests of the three tables and of this parser's payload log (processing time left out). */
export async function warningFingerprints(db: Kysely<DB>): Promise<Record<string, string>> {
  const result = await sql<{ name: string; rows: number; digest: string | null }>`
    SELECT 'warning_version' AS name, count(*)::int AS rows,
           md5(string_agg(v::text, '|' ORDER BY v.warning_version_id)) AS digest FROM warning_version v
    UNION ALL
    SELECT 'warning_text', count(*)::int, md5(string_agg(t::text, '|' ORDER BY t.warning_version_id, t.language,
           t.text_variant)) FROM warning_text t
    UNION ALL
    SELECT 'warning_area', count(*)::int, md5(string_agg(a::text, '|' ORDER BY a.warning_version_id, a.area_kind,
           a.area_id)) FROM warning_area a
    UNION ALL
    SELECT 'warning_gap', count(*)::int, md5(string_agg(g::text, '|' ORDER BY g.warning_version_id, g.closed_at))
      FROM warning_gap g
    UNION ALL
    SELECT 'signal_payload', count(*)::int, md5(string_agg(
             concat_ws(',', p.raw_object_id, p.source_id, p.observed_at, p.producer, p.counts, p.error), '|'
             ORDER BY p.raw_object_id)) FROM signal_payload p WHERE p.producer = ${WARNING_PRODUCER}`.execute(
    db,
  );
  return Object.fromEntries(
    result.rows.map((row) => [row.name, `${row.rows} ${row.digest ?? "-"}`]),
  );
}

const DWD_ID_MS = /\.DWD\.[A-Z]+\.(\d{13})\./;

/** Totals of the versions seen in [from, to), their chains, cells, closures, sizes and digests. */
export async function warningsReport(
  db: Kysely<DB>,
  from: Date,
  to: Date,
): Promise<WarningsReport> {
  const seen = sql`v.known_at < ${to} AND v.last_seen_at >= ${from}`;
  const group = async (key: RawBuilder<unknown>) =>
    asCounts(
      (
        await sql<{ key: string; n: number }>`
          SELECT ${key} AS key, count(*)::int AS n FROM warning_version v WHERE ${seen} GROUP BY 1 ORDER BY 1`.execute(
          db,
        )
      ).rows,
    );
  const payloads = await sql<{ key: string; n: number; errors: number }>`
    SELECT source_id AS key, count(*)::int AS n, count(error)::int AS errors FROM signal_payload
     WHERE producer = ${WARNING_PRODUCER} AND observed_at >= ${from} AND observed_at < ${to}
     GROUP BY 1 ORDER BY 1`.execute(db);
  const events = await sql<{ key: string; n: number }>`
    SELECT v.feed || ' ' || coalesce(v.event_code, '-') || ' ' || coalesce(
             (SELECT t.event FROM warning_text t WHERE t.warning_version_id = v.warning_version_id
               ORDER BY t.language LIMIT 1), '-') AS key, count(*)::int AS n
      FROM warning_version v WHERE ${seen} GROUP BY 1 ORDER BY 1`.execute(db);
  const gaps = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM warning_gap g JOIN warning_version v USING (warning_version_id)
     WHERE ${seen}`.execute(db);
  const refused = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM signal_payload WHERE producer = ${WARNING_PRODUCER}
       AND observed_at >= ${from} AND observed_at < ${to} AND error LIKE 'implausible snapshot%'`.execute(
    db,
  );
  const after = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM warning_version v WHERE ${seen} AND v.last_seen_at > v.closed_at`.execute(
    db,
  );
  const languages = await sql<{ key: string; n: number }>`
    SELECT coalesce(string_agg(DISTINCT t.source_id, ' + ' ORDER BY t.source_id), 'none') AS key, 1 AS n
      FROM warning_version v LEFT JOIN warning_text t ON t.warning_version_id = v.warning_version_id
     WHERE ${seen} AND v.feed = 'dwd_cap' GROUP BY v.warning_version_id`.execute(db);
  const dwdLanguages: Counts = {};
  for (const row of languages.rows) dwdLanguages[row.key] = (dwdLanguages[row.key] ?? 0) + 1;

  const references = await sql<{
    feed: string;
    ref: string;
    by: string;
    sent: string | null;
    found: boolean;
  }>`
    SELECT v.feed, ref.id AS ref, v.message_id AS by,
           (SELECT t->>2 FROM jsonb_array_elements(coalesce(v.fields->'references', '[]')) AS t
             WHERE t->>1 = ref.id LIMIT 1) AS sent,
           EXISTS (SELECT 1 FROM warning_version w WHERE w.feed = v.feed AND w.message_id = ref.id) AS found
      FROM warning_version v CROSS JOIN LATERAL unnest(v.reference_ids) AS ref(id) WHERE ${seen}
     ORDER BY 1, 2, 3`.execute(db);
  const firstPayload = await sql<{ at: Date | null }>`
    SELECT min(observed_at) AS at FROM signal_payload WHERE producer = ${WARNING_PRODUCER}`.execute(
    db,
  );
  const recordingStart = firstPayload.rows[0]?.at?.getTime() ?? null;
  const missing: MissingHead[] = references.rows
    .filter((row) => !row.found)
    .map((row) => {
      const sent = row.sent;
      const idMs = DWD_ID_MS.exec(row.ref)?.[1];
      const at = sent ? Date.parse(sent) : idMs ? Number(idMs) : Number.NaN;
      return {
        feed: row.feed,
        messageId: row.ref,
        referencedBy: row.by,
        sent,
        beforeRecording:
          Number.isFinite(at) && recordingStart !== null ? at < recordingStart : null,
      };
    });

  const cells = await sql<{ kind: string; id: number; links: number; resolved: boolean }>`
    SELECT a.area_kind AS kind, a.area_id AS id, count(*)::int AS links,
           EXISTS (SELECT 1 FROM area r WHERE r.area_kind = a.area_kind AND r.area_id = a.area_id) AS resolved
      FROM warning_area a JOIN warning_version v ON v.warning_version_id = a.warning_version_id
     WHERE ${seen} GROUP BY 1, 2 ORDER BY 1, 2`.execute(db);
  const byKind: Counts = {};
  for (const row of cells.rows) byKind[row.kind] = (byKind[row.kind] ?? 0) + 1;

  const police = await sql<{ versions: number; texts: number }>`
    SELECT (SELECT count(*) FROM warning_version WHERE police)::int AS versions,
           (SELECT count(*) FROM warning_text WHERE police)::int AS texts`.execute(db);
  const bytes = await sql<{ key: string; n: number }>`
    SELECT relname AS key, pg_total_relation_size(oid)::bigint AS n FROM pg_class
     WHERE relname IN ('warning_version', 'warning_text', 'warning_area') AND relkind = 'r' ORDER BY 1`.execute(
    db,
  );
  return {
    window: { from: from.toISOString(), to: to.toISOString() },
    payloads: asCounts(payloads.rows),
    payloadErrors: payloads.rows.reduce((sum, row) => sum + Number(row.errors), 0),
    versionsByFeed: await group(sql`v.feed`),
    versionsByMessageType: await group(sql`v.feed || ' ' || coalesce(v.msg_type, 'none')`),
    versionsBySeverity: await group(sql`v.feed || ' ' || coalesce(v.severity, 'none')`),
    versionsByEvent: asCounts(events.rows),
    closedByReason: await group(sql`v.feed || ' ' || coalesce(v.closed_reason, 'open')`),
    seenAfterClosure: after.rows[0]?.n ?? 0,
    gaps: gaps.rows[0]?.n ?? 0,
    implausibleSnapshots: refused.rows[0]?.n ?? 0,
    dwdLanguages,
    chains: {
      referencing: new Set(references.rows.map((row) => `${row.feed}|${row.by}`)).size,
      references: references.rows.length,
      resolved: references.rows.filter((row) => row.found).length,
      missing,
    },
    cells: {
      distinct: cells.rows.length,
      links: cells.rows.reduce((sum, row) => sum + Number(row.links), 0),
      resolved: cells.rows.filter((row) => row.resolved).length,
      byKind,
      unresolved: cells.rows.filter((row) => !row.resolved).map((row) => `${row.kind} ${row.id}`),
    },
    police: police.rows[0] ?? { versions: 0, texts: 0 },
    bytes: asCounts(bytes.rows.map((row) => ({ key: row.key, n: Number(row.n) }))),
    fingerprints: await warningFingerprints(db),
  };
}

export interface LandCounts {
  readonly stations: number;
  readonly ownCellsWithHeightRule: number;
  readonly ownCellsWithoutHeightRule: number;
  readonly withNearWithHeightRule: number;
  readonly withNearWithoutHeightRule: number;
  readonly heightMissingUnderLimit: number;
}

/**
 * German stop places of a feed version under at least one warning in force at `at` as known at `asOf` (default
 * `at`), by Land: through their own cell (inside or nearest) or also through near cells, with the altitude rule
 * (inside the limits or no limits) or without it. The rule compares limits rounded to the centimetre with station
 * heights sampled from a terrain extract that can be metres off, so a station within a few metres of a limit is
 * counted by its stored height only.
 */
export async function stationsUnderWarnings(
  db: Kysely<DB>,
  feedVersionId: number,
  at: Date,
  asOf: Date | null = null,
): Promise<Record<string, LandCounts>> {
  const result = await sql<{
    land: string;
    stations: number;
    own_rule: number;
    own_any: number;
    near_rule: number;
    near_any: number;
    no_height: number;
  }>`
    WITH w AS (SELECT * FROM stop_place_warnings(${feedVersionId}, ${at}, ${asOf})),
    s AS (
      SELECT ap.stop_place_id, l.land_code FROM area_place ap
        JOIN stop_place_land l ON l.stop_place_id = ap.stop_place_id
       WHERE ap.feed_version_id = ${feedVersionId} AND ap.area_kind = 'municipality' AND ap.relation <> 'near'
    )
    SELECT s.land_code AS land, count(*)::int AS stations,
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM w WHERE w.stop_place_id = s.stop_place_id
        AND w.relation IN ('inside', 'nearest', 'region') AND w.height_rule IN ('inside', 'no_limit')))::int AS own_rule,
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM w WHERE w.stop_place_id = s.stop_place_id
        AND w.relation IN ('inside', 'nearest', 'region')))::int AS own_any,
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM w WHERE w.stop_place_id = s.stop_place_id
        AND w.height_rule IN ('inside', 'no_limit')))::int AS near_rule,
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM w WHERE w.stop_place_id = s.stop_place_id))::int AS near_any,
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM w WHERE w.stop_place_id = s.stop_place_id
        AND w.height_rule = 'no_height'))::int AS no_height
      FROM s GROUP BY 1 ORDER BY 1`.execute(db);
  return Object.fromEntries(
    result.rows.map((row) => [
      row.land,
      {
        stations: row.stations,
        ownCellsWithHeightRule: row.own_rule,
        ownCellsWithoutHeightRule: row.own_any,
        withNearWithHeightRule: row.near_rule,
        withNearWithoutHeightRule: row.near_any,
        heightMissingUnderLimit: row.no_height,
      },
    ]),
  );
}
