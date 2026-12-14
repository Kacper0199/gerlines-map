import type { DB } from "@gerlines/db";
import { type Kysely, sql } from "kysely";
import {
  type CauseMapRow,
  type CauseScheme,
  NEUTRAL_CAUSE,
  neutralVersionValues,
} from "./causes.ts";
import {
  type EquipmentSeed,
  type EquipmentSeen,
  FACILITY_PRODUCER,
  type FacilityStateRow,
} from "./facility-states.ts";
import {
  type Closure,
  type NeutralKey,
  NOTICE_PRODUCER,
  type NoticeRow,
  type Rewrite,
  type SeedRow,
} from "./iris-notices.ts";

const BATCH = 2_000;

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

function* batches<T>(rows: Iterable<T>, size = BATCH): Generator<T[]> {
  let batch: T[] = [];
  for (const row of rows) {
    batch.push(row);
    if (batch.length === size) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length > 0) yield batch;
}

/**
 * Writes notices under `sourceId`. A notice already stored merges with the new one so that the result does
 * not depend on the order or the grouping of runs: the earliest first sighting with its payload, the latest
 * last sighting, the earliest deletion, and the attributes and withdrawal of the run that saw it last (the
 * newer run on a tie). A train label or planned time is never replaced by a missing one: a run without the plan
 * keeps what an earlier run knew. A link to a trip is left as it was.
 *
 * A row the database's persons guard refuses (migration 0111: this writer and the cause map of the database disagree
 * about it) does not fail the run: it is stored in the neutral class under its keyed hash, with nothing from the
 * source, or left out when it has no keyed hash, and counted in `refusals`. Nothing of such a row is logged.
 */
export async function upsertNotices(
  db: Kysely<DB>,
  sourceId: string,
  rows: Iterable<NoticeRow>,
  refusals: GuardRefusals = { storedNeutral: 0, leftOut: 0, droppedOnMove: 0 },
): Promise<number> {
  let written = 0;
  for (const batch of batches(rows)) {
    if (await unlessRefused(db, () => upsertBatch(db, sourceId, batch))) {
      written += batch.length;
      continue;
    }
    for (const row of batch) written += await upsertOrNeutral(db, sourceId, row, refusals);
  }
  return written;
}

/** What the database's persons guard refused of the notices a run wrote, as counts only. */
export interface GuardRefusals {
  /** Rows the guard refused that were then stored in the neutral class. */
  storedNeutral: number;
  /** Rows the guard refused that have no keyed hash to be stored under, and were left out. */
  leftOut: number;
  /** Stored versions the guard refused to move to their keyed hash, dropped since the run stores the neutral version. */
  droppedOnMove: number;
}

const GUARD = "notice_persons_guard";

function refusedByGuard(error: unknown): boolean {
  const { code, constraint } = (error ?? {}) as { code?: unknown; constraint?: unknown };
  return code === "23514" && constraint === GUARD;
}

/**
 * Runs `write` and says whether it stood: false when the persons guard refused it, with nothing of it left behind
 * (inside a transaction the write is taken back to a savepoint, so the transaction goes on). Any other error is
 * thrown on.
 */
async function unlessRefused(db: Kysely<DB>, write: () => Promise<unknown>): Promise<boolean> {
  if (db.isTransaction) await sql`SAVEPOINT notice_guard`.execute(db);
  try {
    await write();
  } catch (error) {
    if (!refusedByGuard(error)) throw error;
    if (db.isTransaction) await sql`ROLLBACK TO SAVEPOINT notice_guard`.execute(db);
    return false;
  }
  if (db.isTransaction) await sql`RELEASE SAVEPOINT notice_guard`.execute(db);
  return true;
}

/** The row as the neutral class stores it: under its keyed hash, with nothing from the source; null without a hash. */
function asNeutral(row: NoticeRow): NoticeRow | null {
  if (row.hashedKey === null) return null;
  return {
    ...row,
    noticeKey: row.hashedKey,
    kind: "neutral",
    causeCode: NEUTRAL_CAUSE,
    code: null,
    category: null,
    priority: null,
    validFrom: null,
    validTo: null,
    issuedAt: null,
    detail: {},
    messageCount: null,
    hashedKey: null,
    variant: "",
    supersededAt: null,
  };
}

async function upsertOrNeutral(
  db: Kysely<DB>,
  sourceId: string,
  row: NoticeRow,
  refusals: GuardRefusals,
): Promise<number> {
  if (await unlessRefused(db, () => upsertBatch(db, sourceId, [row]))) return 1;
  const neutral = asNeutral(row);
  if (neutral && (await unlessRefused(db, () => upsertBatch(db, sourceId, [neutral])))) {
    refusals.storedNeutral += 1;
    return 1;
  }
  refusals.leftOut += 1;
  return 0;
}

async function upsertBatch(
  db: Kysely<DB>,
  sourceId: string,
  batch: readonly NoticeRow[],
): Promise<void> {
  const column = <T>(pick: (row: NoticeRow) => T) => batch.map(pick);
  await sql`
      INSERT INTO train_notice AS t (service_date, source_id, stop_key, notice_key, kind, station_eva, eva,
        train_category, train_number, train_line, train_filter, scheduled_at, code, category, priority,
        valid_from, valid_to, issued_at, cause_code, detail, first_observed_at, last_observed_at, deleted_at,
        withdrawn_at, first_raw_object_id, producer, variant, superseded_at, message_count)
      SELECT u.service_date, ${sourceId}, u.stop_key,
        CASE WHEN u.hashed_key IS NOT NULL AND EXISTS (
          SELECT 1 FROM train_notice x WHERE x.service_date = u.service_date AND x.source_id = ${sourceId}
             AND x.stop_key = u.stop_key AND x.notice_key = u.hashed_key) THEN u.hashed_key ELSE u.notice_key END,
        u.kind, u.station_eva, u.eva,
        u.train_category, u.train_number, u.train_line, u.train_filter, u.scheduled_at, u.code, u.category,
        u.priority, u.valid_from, u.valid_to, u.issued_at, u.cause_code, u.detail::jsonb, u.first_observed_at,
        u.last_observed_at, u.deleted_at, u.withdrawn_at, u.first_raw_object_id, ${NOTICE_PRODUCER},
        u.variant, u.superseded_at, u.message_count
        FROM unnest(
          ${column((r) => r.serviceDate)}::date[], ${column((r) => r.stopKey)}::text[],
          ${column((r) => r.noticeKey)}::text[], ${column((r) => r.kind)}::text[],
          ${column((r) => r.stationEva)}::integer[], ${column((r) => r.eva)}::integer[],
          ${column((r) => r.trainCategory)}::text[], ${column((r) => r.trainNumber)}::text[],
          ${column((r) => r.trainLine)}::text[], ${column((r) => r.trainFilter)}::text[],
          ${column((r) => iso(r.scheduledAt))}::timestamptz[], ${column((r) => r.code)}::smallint[],
          ${column((r) => r.category)}::text[], ${column((r) => r.priority)}::smallint[],
          ${column((r) => iso(r.validFrom))}::timestamptz[], ${column((r) => iso(r.validTo))}::timestamptz[],
          ${column((r) => iso(r.issuedAt))}::timestamptz[], ${column((r) => r.causeCode)}::text[],
          ${column((r) => JSON.stringify(r.detail))}::text[],
          ${column((r) => iso(r.firstObservedAt))}::timestamptz[],
          ${column((r) => iso(r.lastObservedAt))}::timestamptz[],
          ${column((r) => iso(r.deletedAt))}::timestamptz[], ${column((r) => iso(r.withdrawnAt))}::timestamptz[],
          ${column((r) => r.firstRawObjectId)}::uuid[], ${column((r) => r.variant)}::text[],
          ${column((r) => iso(r.supersededAt))}::timestamptz[], ${column((r) => r.messageCount)}::integer[],
          ${column((r) => r.hashedKey)}::text[]
        ) AS u(service_date, stop_key, notice_key, kind, station_eva, eva, train_category, train_number,
          train_line, train_filter, scheduled_at, code, category, priority, valid_from, valid_to, issued_at,
          cause_code, detail, first_observed_at, last_observed_at, deleted_at, withdrawn_at, first_raw_object_id,
          variant, superseded_at, message_count, hashed_key)
      ON CONFLICT (service_date, source_id, stop_key, notice_key, variant) DO UPDATE SET
        first_raw_object_id = CASE WHEN excluded.first_observed_at < t.first_observed_at
          THEN excluded.first_raw_object_id ELSE t.first_raw_object_id END,
        first_observed_at = LEAST(t.first_observed_at, excluded.first_observed_at),
        deleted_at = LEAST(t.deleted_at, excluded.deleted_at),
        withdrawn_at = CASE
          WHEN excluded.last_observed_at > t.last_observed_at THEN excluded.withdrawn_at
          WHEN excluded.last_observed_at < t.last_observed_at THEN t.withdrawn_at
          ELSE LEAST(t.withdrawn_at, excluded.withdrawn_at) END,
        superseded_at = CASE
          WHEN excluded.last_observed_at > t.last_observed_at THEN excluded.superseded_at
          WHEN excluded.last_observed_at < t.last_observed_at THEN t.superseded_at
          ELSE LEAST(t.superseded_at, excluded.superseded_at) END,
        message_count = GREATEST(t.message_count, excluded.message_count),
        kind = CASE WHEN excluded.last_observed_at >= t.last_observed_at THEN excluded.kind ELSE t.kind END,
        station_eva = CASE WHEN excluded.last_observed_at >= t.last_observed_at THEN excluded.station_eva ELSE t.station_eva END,
        eva = CASE WHEN excluded.last_observed_at >= t.last_observed_at THEN excluded.eva ELSE t.eva END,
        train_category = CASE WHEN excluded.last_observed_at >= t.last_observed_at
          THEN coalesce(excluded.train_category, t.train_category) ELSE coalesce(t.train_category, excluded.train_category) END,
        train_number = CASE WHEN excluded.last_observed_at >= t.last_observed_at
          THEN coalesce(excluded.train_number, t.train_number) ELSE coalesce(t.train_number, excluded.train_number) END,
        train_line = CASE WHEN excluded.last_observed_at >= t.last_observed_at
          THEN coalesce(excluded.train_line, t.train_line) ELSE coalesce(t.train_line, excluded.train_line) END,
        train_filter = CASE WHEN excluded.last_observed_at >= t.last_observed_at
          THEN coalesce(excluded.train_filter, t.train_filter) ELSE coalesce(t.train_filter, excluded.train_filter) END,
        scheduled_at = CASE WHEN excluded.last_observed_at >= t.last_observed_at
          THEN coalesce(excluded.scheduled_at, t.scheduled_at) ELSE coalesce(t.scheduled_at, excluded.scheduled_at) END,
        code = CASE WHEN excluded.last_observed_at >= t.last_observed_at THEN excluded.code ELSE t.code END,
        category = CASE WHEN excluded.last_observed_at >= t.last_observed_at THEN excluded.category ELSE t.category END,
        priority = CASE WHEN excluded.last_observed_at >= t.last_observed_at THEN excluded.priority ELSE t.priority END,
        valid_from = CASE WHEN excluded.last_observed_at >= t.last_observed_at THEN excluded.valid_from ELSE t.valid_from END,
        valid_to = CASE WHEN excluded.last_observed_at >= t.last_observed_at THEN excluded.valid_to ELSE t.valid_to END,
        issued_at = CASE WHEN excluded.last_observed_at >= t.last_observed_at THEN excluded.issued_at ELSE t.issued_at END,
        cause_code = CASE WHEN excluded.last_observed_at >= t.last_observed_at THEN excluded.cause_code ELSE t.cause_code END,
        detail = CASE WHEN excluded.last_observed_at >= t.last_observed_at THEN excluded.detail ELSE t.detail END,
        producer = CASE WHEN excluded.last_observed_at >= t.last_observed_at THEN excluded.producer ELSE t.producer END,
        last_observed_at = GREATEST(t.last_observed_at, excluded.last_observed_at)
      WHERE (t.kind, t.station_eva, t.eva, t.train_category, t.train_number, t.train_line, t.train_filter,
             t.scheduled_at, t.code, t.category, t.priority, t.valid_from, t.valid_to, t.issued_at, t.cause_code,
             t.detail, t.first_observed_at, t.last_observed_at, t.deleted_at, t.withdrawn_at,
             t.first_raw_object_id, t.producer, t.superseded_at, t.message_count)
        IS DISTINCT FROM
            (excluded.kind, excluded.station_eva, excluded.eva, excluded.train_category, excluded.train_number,
             excluded.train_line, excluded.train_filter, excluded.scheduled_at, excluded.code, excluded.category,
             excluded.priority, excluded.valid_from, excluded.valid_to, excluded.issued_at, excluded.cause_code,
             excluded.detail, excluded.first_observed_at, excluded.last_observed_at, excluded.deleted_at,
             excluded.withdrawn_at, excluded.first_raw_object_id, excluded.producer, excluded.superseded_at,
             excluded.message_count)`.execute(db);
}

/** Every row of the database's cause map, every version. */
export async function storedCauseMap(db: Kysely<DB>): Promise<CauseMapRow[]> {
  const result = await sql<{
    scheme: CauseScheme;
    source_value: string;
    map_version: number;
    cause_code: string | null;
  }>`SELECT scheme, source_value, map_version, cause_code FROM cause_map`.execute(db);
  return result.rows.map((row) => ({
    scheme: row.scheme,
    sourceValue: row.source_value,
    mapVersion: row.map_version,
    causeCode: row.cause_code,
  }));
}

/** The fingerprint of the key that wrote this database's neutral notices, or null before the first run. */
export async function storedKeyFingerprint(db: Kysely<DB>): Promise<string | null> {
  const result = await sql<{
    fingerprint: string;
  }>`SELECT fingerprint FROM signal_notice_key`.execute(db);
  return result.rows[0]?.fingerprint ?? null;
}

/** Records the key of the first run; returns the fingerprint the database holds afterwards. */
export async function claimKeyFingerprint(
  db: Kysely<DB>,
  fingerprint: string,
): Promise<string | null> {
  await sql`INSERT INTO signal_notice_key (fingerprint) VALUES (${fingerprint}) ON CONFLICT (singleton) DO NOTHING`.execute(
    db,
  );
  return storedKeyFingerprint(db);
}

/**
 * Stored current notices of the given stations last seen in the `hours` before `from`: the state a run that
 * starts at `from` continues. Reads the base table, which only the parser reads.
 */
export async function currentNotices(
  db: Kysely<DB>,
  sourceId: string,
  stations: readonly number[],
  from: number,
  hours: number,
): Promise<SeedRow[]> {
  if (stations.length === 0) return [];
  const since = new Date(from - hours * 3_600_000);
  const result = await sql<{
    service_date: string;
    stop_key: string;
    kind: string;
    notice_key: string;
    variant: string;
    last: Date;
  }>`
    SELECT service_date::text, stop_key, kind, notice_key, variant, last_observed_at AS last FROM train_notice
     WHERE source_id = ${sourceId} AND station_eva = ANY(${stations}::integer[])
       AND service_date >= (${since}::timestamptz AT TIME ZONE 'UTC')::date - 2
       AND last_observed_at >= ${since} AND last_observed_at < ${new Date(from)}
       AND withdrawn_at IS NULL AND superseded_at IS NULL`.execute(db);
  return result.rows.map((row) => ({
    serviceDate: row.service_date,
    stopKey: row.stop_key,
    kind: row.kind,
    noticeKey: row.notice_key,
    variant: row.variant,
    lastObservedAt: row.last.getTime(),
  }));
}

/**
 * A stored version that the current cause map itself sends to the neutral class, as the parser and the database's guard
 * judge it whatever its kind: a code mapped to the neutral class, a HIM category the map does not hold as a cause that
 * involves no person, or a delay or quality code the map does not hold. Such a row can only have been stored under an
 * older map, as IRIS 13 and 67 before D-103.
 */
function neutralByCurrentMap(row: string) {
  const values = neutralVersionValues();
  const code = sql.ref(`${row}.code`);
  const kind = sql.ref(`${row}.kind`);
  const category = sql.ref(`${row}.category`);
  return sql`(
    (${code} IS NOT NULL AND ${code} = ANY(${values.neutralCodes}::smallint[]))
    OR (${category} IS NOT NULL AND ${category} <> ALL(${values.harmlessCategories}::text[]))
    OR (${kind} IN ('delay_cause', 'quality') AND ${code} IS NOT NULL
        AND ${code} <> ALL(${values.harmlessCodes}::smallint[])))`;
}

/**
 * Moves the stored rows of messages that turned neutral at their stop from the plain id to the keyed hash, before
 * the run's own rows are written beside them. A delete and insert, since a compressed chunk refuses an
 * update of the key. A stored version that the current cause map itself sends to the neutral class is not moved but
 * dropped: it is the neutral version of the message, which the run stores from the same answers under the keyed hash
 * with nothing from the source, so no code, version or validity of it is kept. A version the database's persons guard
 * refuses to move is dropped the same way and counted in `refusals`, so the run goes on.
 */
export async function rewriteNeutralized(
  db: Kysely<DB>,
  sourceId: string,
  rewrites: readonly Rewrite[],
  refusals: GuardRefusals = { storedNeutral: 0, leftOut: 0, droppedOnMove: 0 },
): Promise<void> {
  for (const batch of batches(rewrites)) {
    if (await unlessRefused(db, () => moveToHash(db, sourceId, batch))) continue;
    for (const rewrite of batch) {
      for (const variant of await storedVariants(db, sourceId, rewrite)) {
        if (await unlessRefused(db, () => moveToHash(db, sourceId, [rewrite], variant))) continue;
        await dropVersion(db, sourceId, rewrite, variant);
        refusals.droppedOnMove += 1;
      }
    }
  }
}

async function moveToHash(
  db: Kysely<DB>,
  sourceId: string,
  batch: readonly Rewrite[],
  variant: string | null = null,
): Promise<void> {
  const column = <T>(pick: (row: Rewrite) => T) => batch.map(pick);
  await sql`
    WITH u AS (
      SELECT * FROM unnest(
        ${column((r) => r.serviceDate)}::date[], ${column((r) => r.stopKey)}::text[],
        ${column((r) => r.plainKey)}::text[], ${column((r) => r.hashedKey)}::text[]
      ) AS u(service_date, stop_key, plain_key, hashed_key)
    ), moved AS (
      DELETE FROM train_notice t USING u
       WHERE t.service_date = u.service_date AND t.source_id = ${sourceId} AND t.stop_key = u.stop_key
         AND t.notice_key = u.plain_key AND (${variant}::text IS NULL OR t.variant = ${variant}::text)
      RETURNING t.*, u.hashed_key
    )
    INSERT INTO train_notice (service_date, source_id, stop_key, notice_key, kind, station_eva, eva, train_category, train_number, train_line, train_filter, scheduled_at, code, category, priority, valid_from, valid_to, issued_at, cause_code, detail, first_observed_at, last_observed_at, deleted_at, withdrawn_at, variant, superseded_at, message_count, first_raw_object_id, producer, trip_instance_id, stop_index)
    SELECT service_date, source_id, stop_key, hashed_key, kind, station_eva, eva, train_category, train_number, train_line, train_filter, scheduled_at, code, category, priority, valid_from, valid_to, issued_at, cause_code, detail, first_observed_at, last_observed_at, deleted_at, withdrawn_at, variant, superseded_at, message_count, first_raw_object_id, producer, trip_instance_id, stop_index
      FROM moved
     WHERE NOT ${neutralByCurrentMap("moved")}`.execute(db);
}

async function storedVariants(
  db: Kysely<DB>,
  sourceId: string,
  rewrite: Rewrite,
): Promise<string[]> {
  const result = await sql<{ variant: string }>`
    SELECT variant FROM train_notice
     WHERE service_date = ${rewrite.serviceDate}::date AND source_id = ${sourceId}
       AND stop_key = ${rewrite.stopKey} AND notice_key = ${rewrite.plainKey}`.execute(db);
  return result.rows.map((row) => row.variant);
}

async function dropVersion(
  db: Kysely<DB>,
  sourceId: string,
  rewrite: Rewrite,
  variant: string,
): Promise<void> {
  await sql`
    DELETE FROM train_notice
     WHERE service_date = ${rewrite.serviceDate}::date AND source_id = ${sourceId}
       AND stop_key = ${rewrite.stopKey} AND notice_key = ${rewrite.plainKey} AND variant = ${variant}`.execute(
    db,
  );
}

/**
 * Drops, at every stop and keyed hash where the run saw a message neutral, the stored versions under that hash that
 * are not of kind neutral but that the current cause map sends to the neutral class (a message neutral in another
 * version, so an older map stored this version under the hash with its code and validity). The run writes the neutral
 * version itself from the same answers; harmless versions under the hash stay as they are.
 */
export async function dropNeutralVersions(
  db: Kysely<DB>,
  sourceId: string,
  keys: readonly NeutralKey[],
): Promise<void> {
  for (const batch of batches(keys)) {
    const column = <T>(pick: (row: NeutralKey) => T) => batch.map(pick);
    await sql`
      DELETE FROM train_notice t
       USING unnest(${column((r) => r.serviceDate)}::date[], ${column((r) => r.stopKey)}::text[],
                    ${column((r) => r.hashedKey)}::text[]) AS u(service_date, stop_key, hashed_key)
       WHERE t.service_date = u.service_date AND t.source_id = ${sourceId} AND t.stop_key = u.stop_key
         AND t.notice_key = u.hashed_key AND t.kind <> 'neutral'
         AND ${neutralByCurrentMap("t")}`.execute(db);
  }
}

/** Closes stored notices a later run found withdrawn or superseded; a notice already closed stays as it was. */
export async function closeNotices(
  db: Kysely<DB>,
  sourceId: string,
  closures: readonly Closure[],
): Promise<void> {
  for (const batch of batches(closures)) {
    const column = <T>(pick: (row: Closure) => T) => batch.map(pick);
    await sql`
      UPDATE train_notice t SET
        withdrawn_at = CASE WHEN u.how = 'withdrawn' THEN u.at ELSE t.withdrawn_at END,
        superseded_at = CASE WHEN u.how = 'superseded' THEN u.at ELSE t.superseded_at END
        FROM unnest(
          ${column((r) => r.serviceDate)}::date[], ${column((r) => r.stopKey)}::text[],
          ${column((r) => r.noticeKey)}::text[], ${column((r) => r.variant)}::text[],
          ${column((r) => r.how)}::text[], ${column((r) => iso(r.at))}::timestamptz[]
        ) AS u(service_date, stop_key, notice_key, variant, how, at)
       WHERE t.service_date = u.service_date AND t.source_id = ${sourceId} AND t.stop_key = u.stop_key
         AND t.notice_key = u.notice_key AND t.variant = u.variant AND t.withdrawn_at IS NULL
         AND t.superseded_at IS NULL AND t.last_observed_at < u.at`.execute(db);
  }
}

/**
 * Writes state rows, then keeps one row per change for every equipment it touched: a row whose state,
 * explanation and planned return equal the row before it is dropped and `previous_state` is the state of
 * the row before, so runs over days in any order end with the same rows.
 */
export async function upsertFacilityStates(
  db: Kysely<DB>,
  sourceId: string,
  rows: readonly FacilityStateRow[],
): Promise<number> {
  for (const batch of batches(rows)) {
    const column = <T>(pick: (row: FacilityStateRow) => T) => batch.map(pick);
    await sql`
      INSERT INTO facility_state (equipment_number, observed_at, source_id, station_number, type, state,
        state_explanation, resume_on, previous_state, missing, description, operator_name, lon, lat, raw_object_id,
        producer)
      SELECT u.equipment_number, u.observed_at, ${sourceId}, u.station_number, u.type, u.state, u.state_explanation,
        u.resume_on, u.previous_state, u.missing, u.description, u.operator_name, u.lon, u.lat, u.raw_object_id,
        ${FACILITY_PRODUCER}
        FROM unnest(
          ${column((r) => r.equipmentNumber)}::bigint[], ${column((r) => iso(r.observedAt))}::timestamptz[],
          ${column((r) => r.stationNumber)}::integer[], ${column((r) => r.type)}::text[],
          ${column((r) => r.state)}::text[], ${column((r) => r.stateExplanation)}::text[],
          ${column((r) => r.resumeOn)}::date[], ${column((r) => r.previousState)}::text[],
          ${column((r) => r.missing)}::boolean[],
          ${column((r) => r.description)}::text[], ${column((r) => r.operatorName)}::text[],
          ${column((r) => r.lon)}::double precision[], ${column((r) => r.lat)}::double precision[],
          ${column((r) => r.rawObjectId)}::uuid[]
        ) AS u(equipment_number, observed_at, station_number, type, state, state_explanation, resume_on,
          previous_state, missing, description, operator_name, lon, lat, raw_object_id)
      ON CONFLICT (equipment_number, observed_at) DO NOTHING`.execute(db);
  }
  const equipment = [...new Set(rows.map((row) => row.equipmentNumber))];
  if (equipment.length === 0) return 0;
  await sql`
    WITH ordered AS (
      SELECT equipment_number, observed_at,
        row_number() OVER w AS position,
        (lag(state) OVER w = state
          AND lag(state_explanation) OVER w IS NOT DISTINCT FROM state_explanation
          AND lag(resume_on) OVER w IS NOT DISTINCT FROM resume_on
          AND lag(missing) OVER w = missing) AS repeats
        FROM facility_state WHERE equipment_number = ANY(${equipment}::bigint[])
      WINDOW w AS (PARTITION BY equipment_number ORDER BY observed_at)
    )
    DELETE FROM facility_state f USING ordered o
     WHERE f.equipment_number = o.equipment_number AND f.observed_at = o.observed_at
       AND o.position > 1 AND o.repeats`.execute(db);
  await sql`
    UPDATE facility_state f SET previous_state = o.previous_state
      FROM (SELECT equipment_number, observed_at,
              lag(state) OVER (PARTITION BY equipment_number ORDER BY observed_at) AS previous_state
              FROM facility_state WHERE equipment_number = ANY(${equipment}::bigint[])) o
     WHERE f.equipment_number = o.equipment_number AND f.observed_at = o.observed_at
       AND f.previous_state IS DISTINCT FROM o.previous_state`.execute(db);
  return rows.length;
}

/** First and last sighting of each equipment, merged with what earlier runs stored. */
export async function upsertEquipment(
  db: Kysely<DB>,
  sourceId: string,
  rows: readonly EquipmentSeen[],
): Promise<void> {
  for (const batch of batches(rows)) {
    const column = <T>(pick: (row: EquipmentSeen) => T) => batch.map(pick);
    await sql`
      INSERT INTO facility_equipment AS t (equipment_number, source_id, station_number, type, first_seen_at,
        last_seen_at)
      SELECT u.equipment_number, ${sourceId}, u.station_number, u.type, u.first_seen_at, u.last_seen_at
        FROM unnest(
          ${column((r) => r.equipmentNumber)}::bigint[], ${column((r) => r.stationNumber)}::integer[],
          ${column((r) => r.type)}::text[], ${column((r) => iso(r.firstSeenAt))}::timestamptz[],
          ${column((r) => iso(r.lastSeenAt))}::timestamptz[]
        ) AS u(equipment_number, station_number, type, first_seen_at, last_seen_at)
      ON CONFLICT (equipment_number) DO UPDATE SET
        station_number = CASE WHEN excluded.last_seen_at >= t.last_seen_at THEN excluded.station_number
          ELSE t.station_number END,
        type = CASE WHEN excluded.last_seen_at >= t.last_seen_at THEN excluded.type ELSE t.type END,
        first_seen_at = LEAST(t.first_seen_at, excluded.first_seen_at),
        last_seen_at = GREATEST(t.last_seen_at, excluded.last_seen_at)
      WHERE (t.station_number, t.type, t.first_seen_at, t.last_seen_at)
        IS DISTINCT FROM (excluded.station_number, excluded.type, excluded.first_seen_at, excluded.last_seen_at)`.execute(
      db,
    );
  }
}

/** For each equipment seen before `from`: its last sighting and its stored state as of then. */
export async function equipmentBefore(
  db: Kysely<DB>,
  from: number,
): Promise<Map<number, EquipmentSeed>> {
  const result = await sql<{
    equipment_number: string;
    last_seen_at: Date;
    station_number: number;
    type: "ELEVATOR" | "ESCALATOR";
    state: "ACTIVE" | "INACTIVE" | "UNKNOWN";
    state_explanation: string | null;
    resume_on: string | null;
    missing: boolean;
    description: string | null;
    operator_name: string | null;
    lon: number | null;
    lat: number | null;
  }>`
    SELECT e.equipment_number::text, least(e.last_seen_at, ${new Date(from)}) AS last_seen_at, s.station_number,
           s.type, s.state, s.state_explanation, s.resume_on::text, s.missing, s.description, s.operator_name,
           s.lon, s.lat
      FROM facility_equipment e
      JOIN LATERAL (SELECT * FROM facility_state f WHERE f.equipment_number = e.equipment_number
                     AND f.observed_at < ${new Date(from)} ORDER BY f.observed_at DESC LIMIT 1) s ON true
     WHERE e.first_seen_at < ${new Date(from)}`.execute(db);
  return new Map(
    result.rows.map((row) => [
      Number(row.equipment_number),
      {
        lastSeenAt: row.last_seen_at.getTime(),
        row: {
          equipmentNumber: Number(row.equipment_number),
          stationNumber: row.station_number,
          type: row.type,
          state: row.state,
          stateExplanation: row.state_explanation,
          resumeOn: row.resume_on,
          missing: row.missing,
          description: row.description,
          operatorName: row.operator_name,
          lon: row.lon,
          lat: row.lat,
        },
      },
    ]),
  );
}

export interface PayloadRow {
  readonly rawObjectId: string;
  readonly sourceId: string;
  readonly observedAt: number;
  readonly producer: string;
  readonly counts: Readonly<Record<string, number>>;
  readonly error: string | null;
}

/**
 * Records that payloads were read. A payload read again by the same producer with the same outcome keeps
 * its row as it was, processing time included; a new producer or outcome replaces it.
 */
export async function recordPayloads(db: Kysely<DB>, rows: readonly PayloadRow[]): Promise<void> {
  for (const batch of batches(rows)) {
    const column = <T>(pick: (row: PayloadRow) => T) => batch.map(pick);
    await sql`
      INSERT INTO signal_payload AS p (raw_object_id, source_id, observed_at, processed_at, producer, counts, error)
      SELECT u.raw_object_id, u.source_id, u.observed_at, now(), u.producer, u.counts::jsonb, u.error
        FROM unnest(
          ${column((r) => r.rawObjectId)}::uuid[], ${column((r) => r.sourceId)}::text[],
          ${column((r) => iso(r.observedAt))}::timestamptz[], ${column((r) => r.producer)}::text[],
          ${column((r) => JSON.stringify(r.counts))}::text[], ${column((r) => r.error)}::text[]
        ) AS u(raw_object_id, source_id, observed_at, producer, counts, error)
      ON CONFLICT (raw_object_id) DO UPDATE SET
        processed_at = excluded.processed_at, producer = excluded.producer, counts = excluded.counts,
        error = excluded.error, observed_at = excluded.observed_at
      WHERE p.producer IS DISTINCT FROM excluded.producer OR p.counts IS DISTINCT FROM excluded.counts
         OR p.error IS DISTINCT FROM excluded.error`.execute(db);
  }
}
