import type { DB } from "@gerlines/db";
import { type Kysely, sql } from "kysely";
import {
  type AreaRow,
  CLOSED_REASON_ORDER,
  type Closure,
  type Gap,
  policeDeleteAfter,
  type TextClosure,
  type TextRow,
  type VersionRow,
} from "./book.ts";
import { FEEDS, type Feed, WARNING_PRODUCER } from "./model.ts";

const BATCH = 1_000;

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

function* batches<T>(rows: readonly T[], size = BATCH): Generator<T[]> {
  for (let start = 0; start < rows.length; start += size) yield rows.slice(start, start + size);
}

const REASONS = sql.raw(`ARRAY[${CLOSED_REASON_ORDER.map((r) => `'${r}'`).join(", ")}]::text[]`);

/**
 * Writes versions. A stored version keeps its fields (they are its identity) and merges what runs saw of it: the
 * earliest sighting with its payload and the latest sighting, so the result does not depend on the order of runs.
 */
export async function upsertVersions(db: Kysely<DB>, rows: readonly VersionRow[]): Promise<number> {
  for (const batch of batches(rows)) {
    const column = <T>(pick: (row: VersionRow) => T) => batch.map(pick);
    const spec = (row: VersionRow) => FEEDS[row.feed];
    await sql`
      INSERT INTO warning_version AS t (warning_version_id, feed, source_id, message_id, variant, msg_type, status,
        scope, sender, sent_at, effective_at, onset_at, start_at, expires_at, categories, event_code, event_groups,
        severity, urgency, certainty, response_type, reference_ids, geom, source_updated_at, fields, police,
        display, licence, attribution, known_at, last_seen_at, first_raw_object_id, producer)
      SELECT u.id, u.feed, u.source_id, u.message_id, u.variant, u.msg_type, u.status, u.scope, u.sender, u.sent_at,
        u.effective_at, u.onset_at, u.start_at, u.expires_at,
        CASE WHEN u.categories IS NULL THEN NULL ELSE ARRAY(SELECT e.value FROM jsonb_array_elements_text(
          u.categories::jsonb) WITH ORDINALITY AS e(value, n) ORDER BY e.n) END,
        u.event_code,
        CASE WHEN u.event_groups IS NULL THEN NULL ELSE ARRAY(SELECT e.value FROM jsonb_array_elements_text(
          u.event_groups::jsonb) WITH ORDINALITY AS e(value, n) ORDER BY e.n) END,
        u.severity, u.urgency, u.certainty, u.response_type,
        ARRAY(SELECT e.value FROM jsonb_array_elements_text(u.reference_ids::jsonb) WITH ORDINALITY AS e(value, n)
          ORDER BY e.n),
        CASE WHEN u.geometry IS NULL THEN NULL ELSE ST_SetSRID(ST_GeomFromGeoJSON(u.geometry), 4326) END,
        u.source_updated_at,
        u.fields::jsonb, u.police, u.display, u.licence, u.attribution, u.known_at, u.last_seen_at,
        u.first_raw_object_id, ${WARNING_PRODUCER}
        FROM unnest(
          ${column((r) => r.id)}::uuid[], ${column((r) => r.feed)}::text[], ${column((r) => r.sourceId)}::text[],
          ${column((r) => r.item.messageId)}::text[], ${column((r) => r.variant)}::text[],
          ${column((r) => r.item.msgType)}::text[], ${column((r) => r.item.status)}::text[],
          ${column((r) => r.item.scope)}::text[], ${column((r) => r.item.sender)}::text[],
          ${column((r) => iso(r.item.sentAt))}::timestamptz[], ${column((r) => iso(r.item.effectiveAt))}::timestamptz[],
          ${column((r) => iso(r.item.onsetAt))}::timestamptz[], ${column((r) => iso(r.item.startAt))}::timestamptz[],
          ${column((r) => iso(r.item.expiresAt))}::timestamptz[],
          ${column((r) => (r.item.categories === null ? null : JSON.stringify(r.item.categories)))}::text[],
          ${column((r) => r.item.eventCode)}::text[],
          ${column((r) => (r.item.eventGroups === null ? null : JSON.stringify(r.item.eventGroups)))}::text[],
          ${column((r) => r.item.severity)}::text[], ${column((r) => r.item.urgency)}::text[],
          ${column((r) => r.item.certainty)}::text[], ${column((r) => r.item.responseType)}::text[],
          ${column((r) => JSON.stringify(r.item.referenceIds))}::text[], ${column((r) => r.item.geometry)}::text[],
          ${column((r) => iso(r.sourceUpdatedAt))}::timestamptz[],
          ${column((r) => JSON.stringify(r.item.fields))}::text[], ${column((r) => spec(r).police)}::boolean[],
          ${column((r) => spec(r).display)}::text[], ${column((r) => spec(r).licence)}::text[],
          ${column((r) => spec(r).attribution)}::text[], ${column((r) => iso(r.knownAt))}::timestamptz[],
          ${column((r) => iso(r.lastSeenAt))}::timestamptz[], ${column((r) => r.firstRawObjectId)}::uuid[]
        ) AS u(id, feed, source_id, message_id, variant, msg_type, status, scope, sender, sent_at, effective_at,
          onset_at, start_at, expires_at, categories, event_code, event_groups, severity, urgency, certainty,
          response_type, reference_ids, geometry, source_updated_at, fields, police, display, licence, attribution, known_at,
          last_seen_at, first_raw_object_id)
      ON CONFLICT (warning_version_id) DO UPDATE SET
        first_raw_object_id = CASE WHEN excluded.known_at < t.known_at THEN excluded.first_raw_object_id
          ELSE t.first_raw_object_id END,
        known_at = LEAST(t.known_at, excluded.known_at),
        last_seen_at = GREATEST(t.last_seen_at, excluded.last_seen_at),
        source_updated_at = CASE WHEN excluded.last_seen_at > t.last_seen_at THEN excluded.source_updated_at
          ELSE t.source_updated_at END
      WHERE excluded.known_at < t.known_at OR excluded.last_seen_at > t.last_seen_at`.execute(db);
  }
  return rows.length;
}

/** Writes texts; a stored text merges sightings like a version. Police texts carry the instant they expire. */
export async function upsertTexts(db: Kysely<DB>, rows: readonly TextRow[]): Promise<number> {
  for (const batch of batches(rows)) {
    const column = <T>(pick: (row: TextRow) => T) => batch.map(pick);
    await sql`
      INSERT INTO warning_text AS t (warning_version_id, language, text_variant, source_id, event, headline,
        description, instruction, sender_name, web, contact, parameters, police, delete_after,
        known_at, last_seen_at, first_raw_object_id)
      SELECT u.version_id, u.language, u.text_variant, u.source_id, u.event, u.headline, u.description,
        u.instruction, u.sender_name, u.web, u.contact, u.parameters::jsonb, u.police,
        u.delete_after, u.known_at, u.last_seen_at, u.first_raw_object_id
        FROM unnest(
          ${column((r) => r.versionId)}::uuid[], ${column((r) => r.text.language)}::text[],
          ${column((r) => r.textVariant)}::text[], ${column((r) => r.sourceId)}::text[],
          ${column((r) => r.text.event)}::text[], ${column((r) => r.text.headline)}::text[],
          ${column((r) => r.text.description)}::text[], ${column((r) => r.text.instruction)}::text[],
          ${column((r) => r.text.senderName)}::text[], ${column((r) => r.text.web)}::text[],
          ${column((r) => r.text.contact)}::text[], ${column((r) => JSON.stringify(r.text.parameters))}::text[],
          ${column((r) => r.police)}::boolean[],
          ${column((r) => (r.police ? iso(policeDeleteAfter(r.knownAt, r.expiresAt)) : null))}::timestamptz[],
          ${column((r) => iso(r.knownAt))}::timestamptz[], ${column((r) => iso(r.lastSeenAt))}::timestamptz[],
          ${column((r) => r.firstRawObjectId)}::uuid[]
        ) AS u(version_id, language, text_variant, source_id, event, headline, description, instruction,
          sender_name, web, contact, parameters, police, delete_after, known_at, last_seen_at,
          first_raw_object_id)
      ON CONFLICT (warning_version_id, language, text_variant) DO UPDATE SET
        first_raw_object_id = CASE WHEN excluded.known_at < t.known_at THEN excluded.first_raw_object_id
          ELSE t.first_raw_object_id END,
        source_id = CASE WHEN excluded.known_at < t.known_at THEN excluded.source_id ELSE t.source_id END,
        known_at = LEAST(t.known_at, excluded.known_at),
        last_seen_at = GREATEST(t.last_seen_at, excluded.last_seen_at),
        delete_after = LEAST(t.delete_after, excluded.delete_after)
      WHERE excluded.known_at < t.known_at OR excluded.last_seen_at > t.last_seen_at`.execute(db);
  }
  return rows.length;
}

export async function insertAreas(db: Kysely<DB>, rows: readonly AreaRow[]): Promise<number> {
  for (const batch of batches(rows, 5_000)) {
    const column = <T>(pick: (row: AreaRow) => T) => batch.map(pick);
    await sql`
      INSERT INTO warning_area (warning_version_id, area_kind, area_id, altitude_ft, ceiling_ft)
      SELECT * FROM unnest(
        ${column((r) => r.versionId)}::uuid[], ${column((r) => r.kind)}::text[], ${column((r) => r.id)}::integer[],
        ${column((r) => r.altitudeFt)}::double precision[], ${column((r) => r.ceilingFt)}::double precision[])
      ON CONFLICT DO NOTHING`.execute(db);
  }
  return rows.length;
}

/**
 * Closes versions. Of all closures a version gets from any run, the earliest stands (on the same instant the more
 * specific reason, then the lower closer), so runs in any order end with the same row. A closure is never before
 * the version was known.
 */
export async function applyClosures(db: Kysely<DB>, closures: readonly Closure[]): Promise<void> {
  for (const batch of batches(closures)) {
    const column = <T>(pick: (row: Closure) => T) => batch.map(pick);
    await sql`
      UPDATE warning_version v SET closed_at = c.at, closed_reason = c.reason, closed_by = c.by
        FROM (
          SELECT u.id, greatest(u.at, w.known_at) AS at, u.reason, u.by
            FROM unnest(${column((r) => r.versionId)}::uuid[], ${column((r) => iso(r.at))}::timestamptz[],
                        ${column((r) => r.reason)}::text[], ${column((r) => r.by)}::text[]) AS u(id, at, reason, by)
            JOIN warning_version w ON w.warning_version_id = u.id
        ) c
       WHERE v.warning_version_id = c.id
         AND (v.closed_at IS NULL OR (c.at, array_position(${REASONS}, c.reason), coalesce(c.by, ''))
              < (v.closed_at, array_position(${REASONS}, v.closed_reason), coalesce(v.closed_by, '')))`.execute(
      db,
    );
  }
}

/**
 * Closes every stored version that a stored update or cancel references, at the instant that message became
 * known, for the messages a run touched (as referencing or referenced). Read from stored rows, so a reference seen
 * in one run closes a version written in another.
 */
export async function closeReferenced(
  db: Kysely<DB>,
  touched: ReadonlyMap<Feed, ReadonlySet<string>>,
): Promise<void> {
  for (const [feed, ids] of touched) {
    const list = [...ids];
    if (list.length === 0) continue;
    await sql`
      WITH refs AS (
        SELECT r.feed, ref.id AS message_id, r.known_at AS at, r.message_id AS by,
               CASE WHEN r.msg_type = 'Cancel' THEN 'cancelled' ELSE 'updated' END AS reason
          FROM warning_version r CROSS JOIN LATERAL unnest(r.reference_ids) AS ref(id)
         WHERE r.feed = ${feed} AND (r.message_id = ANY(${list}::text[]) OR r.reference_ids && ${list}::text[])
      ), target AS (
        SELECT DISTINCT ON (v.warning_version_id) v.warning_version_id AS id,
               greatest(refs.at, v.known_at) AS at, refs.reason, refs.by
          FROM refs JOIN warning_version v ON v.feed = refs.feed AND v.message_id = refs.message_id
         WHERE v.message_id <> refs.by
         ORDER BY v.warning_version_id, greatest(refs.at, v.known_at), array_position(${REASONS}, refs.reason), refs.by
      )
      UPDATE warning_version v SET closed_at = c.at, closed_reason = c.reason, closed_by = c.by
        FROM target c
       WHERE v.warning_version_id = c.id
         AND (v.closed_at IS NULL OR (c.at, array_position(${REASONS}, c.reason), c.by)
              < (v.closed_at, array_position(${REASONS}, v.closed_reason), coalesce(v.closed_by, '')))`.execute(
      db,
    );
  }
}

/**
 * Clears what a run derives again from its window on: closings by leaving or by another variant at or after `from`
 * and the gaps that began then. Earlier closings and closings by updates and cancels stay.
 */
export async function clearDerived(
  db: Kysely<DB>,
  versionIds: readonly string[],
  from: number,
): Promise<void> {
  if (versionIds.length === 0) return;
  const at = new Date(from);
  await sql`
    UPDATE warning_version SET closed_at = NULL, closed_reason = NULL, closed_by = NULL
     WHERE warning_version_id = ANY(${versionIds}::uuid[])
       AND closed_reason IN ('vanished', 'expired', 'changed') AND closed_at >= ${at}`.execute(db);
  await sql`
    DELETE FROM warning_gap WHERE warning_version_id = ANY(${versionIds}::uuid[]) AND closed_at >= ${at}`.execute(
    db,
  );
}

/**
 * Reopens versions the run sees carried again after a stored closing by leaving from before the run: the closing
 * becomes a gap up to the run's first sighting and the version is open again (never a second row).
 */
export async function reopenReturned(
  db: Kysely<DB>,
  versions: readonly VersionRow[],
  from: number,
): Promise<number> {
  if (versions.length === 0) return 0;
  const result = await sql`
    WITH u AS (
      SELECT * FROM unnest(${versions.map((v) => v.id)}::uuid[],
        ${versions.map((v) => iso(v.knownAt))}::timestamptz[]) AS u(id, seen)
    ), reopened AS (
      INSERT INTO warning_gap (warning_version_id, closed_at, reopened_at, closed_reason)
      SELECT v.warning_version_id, v.closed_at, u.seen, v.closed_reason
        FROM warning_version v JOIN u ON u.id = v.warning_version_id
       WHERE v.closed_reason IN ('vanished', 'expired') AND v.closed_at < ${new Date(from)}
         AND v.closed_at < u.seen
      ON CONFLICT (warning_version_id, closed_at) DO UPDATE SET reopened_at = excluded.reopened_at
      RETURNING warning_version_id
    )
    UPDATE warning_version v SET closed_at = NULL, closed_reason = NULL, closed_by = NULL
      FROM reopened r WHERE v.warning_version_id = r.warning_version_id`.execute(db);
  return Number(result.numAffectedRows ?? 0n);
}

export async function insertGaps(db: Kysely<DB>, gaps: readonly Gap[]): Promise<void> {
  for (const batch of batches(gaps)) {
    const column = <T>(pick: (row: Gap) => T) => batch.map(pick);
    await sql`
      INSERT INTO warning_gap (warning_version_id, closed_at, reopened_at, closed_reason)
      SELECT * FROM unnest(${column((r) => r.versionId)}::uuid[], ${column((r) => iso(r.closedAt))}::timestamptz[],
        ${column((r) => iso(r.reopenedAt))}::timestamptz[], ${column((r) => r.reason)}::text[])
      ON CONFLICT (warning_version_id, closed_at) DO UPDATE SET reopened_at = excluded.reopened_at,
        closed_reason = excluded.closed_reason
      WHERE (warning_gap.reopened_at, warning_gap.closed_reason) IS DISTINCT FROM
            (excluded.reopened_at, excluded.closed_reason)`.execute(db);
  }
}

/** Closes texts whose wording a later payload replaced; the earliest replacement stands. */
export async function applyTextClosures(
  db: Kysely<DB>,
  closures: readonly TextClosure[],
): Promise<void> {
  for (const batch of batches(closures)) {
    const column = <T>(pick: (row: TextClosure) => T) => batch.map(pick);
    await sql`
      UPDATE warning_text t SET closed_at = u.at
        FROM unnest(${column((r) => r.versionId)}::uuid[], ${column((r) => r.language)}::text[],
                    ${column((r) => r.textVariant)}::text[], ${column((r) => iso(r.at))}::timestamptz[])
          AS u(version_id, language, text_variant, at)
       WHERE t.warning_version_id = u.version_id AND t.language = u.language AND t.text_variant = u.text_variant
         AND u.at > t.known_at AND (t.closed_at IS NULL OR u.at < t.closed_at)`.execute(db);
  }
}

/**
 * Rule 4 for police texts: a text expires with its warning (its expiry or its closing, at most 30 days after it was
 * seen) and is deleted once that instant has passed. Returns the number of texts deleted.
 */
export async function expirePoliceTexts(db: Kysely<DB>, now: number): Promise<number> {
  await sql`
    UPDATE warning_text t SET delete_after = v.closed_at
      FROM warning_version v
     WHERE t.police AND v.warning_version_id = t.warning_version_id AND v.closed_at IS NOT NULL
       AND v.closed_at < t.delete_after`.execute(db);
  const deleted =
    await sql`DELETE FROM warning_text WHERE police AND delete_after <= ${new Date(now)}`.execute(
      db,
    );
  return Number(deleted.numAffectedRows ?? 0n);
}

/**
 * Adds to the error of the payload log rows an earlier run wrote for refused payloads that this run saw superseded,
 * once: a row whose error already names a supersession is left as it was.
 */
export async function markSuperseded(
  db: Kysely<DB>,
  rows: readonly { readonly rawObjectId: string; readonly suffix: string }[],
): Promise<void> {
  for (const batch of batches(rows)) {
    const ids = batch.map((row) => row.rawObjectId);
    const suffixes = batch.map((row) => row.suffix);
    await sql`
      UPDATE signal_payload p SET error = p.error || u.suffix, processed_at = now()
        FROM unnest(${ids}::uuid[], ${suffixes}::text[]) AS u(raw_object_id, suffix)
       WHERE p.raw_object_id = u.raw_object_id AND p.producer = ${WARNING_PRODUCER}
         AND p.error IS NOT NULL AND position('; superseded by ' IN p.error) = 0`.execute(db);
  }
}

/**
 * Rewrites, as read, the payload log rows an earlier run wrote for refused payloads that this run saw confirmed.
 * Only rows that exist are changed: a payload no run has read keeps having no row. A row that already reads so is
 * left as it was, processing time included.
 */
export async function rewriteConfirmed(
  db: Kysely<DB>,
  rows: readonly {
    readonly rawObjectId: string;
    readonly counts: Readonly<Record<string, number>>;
  }[],
): Promise<void> {
  for (const batch of batches(rows)) {
    const ids = batch.map((row) => row.rawObjectId);
    const counts = batch.map((row) => JSON.stringify(row.counts));
    await sql`
      UPDATE signal_payload p SET counts = u.counts::jsonb, error = NULL, processed_at = now()
        FROM unnest(${ids}::uuid[], ${counts}::text[]) AS u(raw_object_id, counts)
       WHERE p.raw_object_id = u.raw_object_id AND p.producer = ${WARNING_PRODUCER}
         AND (p.error IS NOT NULL OR p.counts IS DISTINCT FROM u.counts::jsonb)`.execute(db);
  }
}
