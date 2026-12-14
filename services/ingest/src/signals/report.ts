import type { DB } from "@gerlines/db";
import { type Kysely, sql } from "kysely";

/**
 * Totals of the notices and lift states stored for a window, to check a run of the parser. Every figure is a
 * total over the window or a count by kind or cause; nothing here groups by station, stop or place, so a
 * cause that involves persons is never counted per place (rule 1 of docs/signals.md).
 */
export interface SignalsReport {
  readonly window: { readonly from: string; readonly to: string };
  readonly noticesByKind: Readonly<Record<string, number>>;
  readonly messageIdsByKind: Readonly<Record<string, number>>;
  readonly changedEvents: Readonly<Record<string, number>>;
  readonly delayCausesByCause: Readonly<Record<string, number>>;
  readonly noticesWithTrainLabel: number;
  /** Free messages without a cause, summed over their stops' count rows (a message at two stations counts twice). */
  readonly freeMessagesCounted: number;
  readonly facility: {
    readonly equipment: number;
    readonly rows: number;
    readonly changes: number;
    readonly stateChanges: number;
    readonly missingRows: number;
    readonly rejectedEntries: number;
    readonly wentInactive: Readonly<Record<string, number>>;
  };
  readonly payloads: Readonly<Record<string, number>>;
  readonly payloadErrors: number;
  readonly bytes: Readonly<Record<string, number>>;
  readonly fingerprints: Readonly<Record<string, string>>;
}

const MESSAGE_KINDS = ["delay_cause", "quality", "him", "free", "ibis", "other_message"];

const asRecord = (rows: readonly { key: string; n: number }[]): Record<string, number> =>
  Object.fromEntries(rows.map((row) => [row.key, Number(row.n)]));

/** Notices seen inside [from, to), lift rows observed inside it, payloads observed inside it. */
export async function signalsReport(db: Kysely<DB>, from: Date, to: Date): Promise<SignalsReport> {
  const seen = sql`first_observed_at < ${to} AND last_observed_at >= ${from}`;
  const byKind = await sql<{ key: string; n: number }>`
    /* place-lint reviewed: totals over the whole network for the parser's own check, nothing per station or stop */
    SELECT kind AS key, count(*)::int AS n FROM train_notice WHERE ${seen} GROUP BY kind ORDER BY kind`.execute(
    db,
  );
  const ids = await sql<{ key: string; n: number }>`
    /* place-lint reviewed: totals over the whole network for the parser's own check, nothing per station or stop */
    SELECT kind AS key, count(DISTINCT notice_key)::int AS n FROM train_notice
     WHERE ${seen} AND kind = ANY(${MESSAGE_KINDS}::text[]) GROUP BY kind ORDER BY kind`.execute(
    db,
  );
  const events = await sql<{ key: string; n: number }>`
    /* place-lint reviewed: totals over the whole network for the parser's own check, nothing per station or stop */
    SELECT kind AS key, count(DISTINCT (stop_key, detail->>'side'))::int AS n FROM train_notice
     WHERE ${seen} AND kind IN ('platform_change', 'path_change', 'cancelled', 'added', 'planned_cancelled') GROUP BY kind ORDER BY kind`.execute(
    db,
  );
  const causes = await sql<{ key: string; n: number }>`
    /* place-lint reviewed: totals over the whole network for the parser's own check, nothing per station or stop */
    SELECT coalesce(cause_code, 'none') AS key, count(*)::int AS n FROM train_notice
     WHERE ${seen} AND kind IN ('delay_cause', 'neutral') GROUP BY 1 ORDER BY 1`.execute(db);
  const free = await sql<{ n: number }>`
    /* place-lint reviewed: totals over the whole network for the parser's own check, nothing per station or stop */
    SELECT coalesce(sum(message_count), 0)::int AS n FROM train_notice WHERE ${seen} AND notice_key = 'free'`.execute(
    db,
  );
  const labelled = await sql<{ n: number }>`
    /* place-lint reviewed: totals over the whole network for the parser's own check, nothing per station or stop */
    SELECT count(*)::int AS n FROM train_notice WHERE ${seen} AND train_number IS NOT NULL`.execute(
    db,
  );
  const facility = await sql<{
    equipment: number;
    rows: number;
    changes: number;
    state_changes: number;
    missing: number;
  }>`
    SELECT (SELECT count(DISTINCT equipment_number) FROM facility_state WHERE observed_at < ${to})::int AS equipment,
           count(*)::int AS rows,
           count(*) FILTER (WHERE previous_state IS NOT NULL)::int AS changes,
           count(*) FILTER (WHERE previous_state IS DISTINCT FROM state AND previous_state IS NOT NULL
                              AND NOT missing AND NOT coalesce(previous_missing, false))::int AS state_changes,
           count(*) FILTER (WHERE missing)::int AS missing
      FROM (SELECT f.*, lag(f.missing) OVER (PARTITION BY f.equipment_number ORDER BY f.observed_at) AS previous_missing
              FROM facility_state f) f
     WHERE observed_at >= ${from} AND observed_at < ${to}`.execute(db);
  const rejected = await sql<{ n: number }>`
    SELECT coalesce(sum((counts->>'rejected')::int), 0)::int AS n FROM signal_payload
     WHERE observed_at >= ${from} AND observed_at < ${to}`.execute(db);
  const inactive = await sql<{ key: string; n: number }>`
    SELECT type AS key, count(*)::int AS n FROM facility_state
     WHERE observed_at >= ${from} AND observed_at < ${to} AND state = 'INACTIVE'
       AND previous_state IS NOT NULL AND previous_state <> 'INACTIVE'
     GROUP BY type ORDER BY type`.execute(db);
  const payloads = await sql<{ key: string; n: number }>`
    SELECT producer AS key, count(*)::int AS n FROM signal_payload
     WHERE observed_at >= ${from} AND observed_at < ${to} GROUP BY producer ORDER BY producer`.execute(
    db,
  );
  const errors = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM signal_payload
     WHERE observed_at >= ${from} AND observed_at < ${to} AND error IS NOT NULL`.execute(db);
  const bytes = await sql<{ notices: string; facilities: string; payloads: string }>`
    SELECT hypertable_size('train_notice')::text AS notices, hypertable_size('facility_state')::text AS facilities,
           pg_total_relation_size('signal_payload')::text AS payloads`.execute(db);
  const facilityRow = facility.rows[0];
  const bytesRow = bytes.rows[0];
  return {
    window: { from: from.toISOString(), to: to.toISOString() },
    noticesByKind: asRecord(byKind.rows),
    messageIdsByKind: asRecord(ids.rows),
    changedEvents: asRecord(events.rows),
    delayCausesByCause: asRecord(causes.rows),
    noticesWithTrainLabel: labelled.rows[0]?.n ?? 0,
    freeMessagesCounted: free.rows[0]?.n ?? 0,
    facility: {
      equipment: facilityRow?.equipment ?? 0,
      rows: facilityRow?.rows ?? 0,
      changes: facilityRow?.changes ?? 0,
      stateChanges: facilityRow?.state_changes ?? 0,
      missingRows: facilityRow?.missing ?? 0,
      rejectedEntries: rejected.rows[0]?.n ?? 0,
      wentInactive: asRecord(inactive.rows),
    },
    payloads: asRecord(payloads.rows),
    payloadErrors: errors.rows[0]?.n ?? 0,
    bytes: {
      trainNotice: Number(bytesRow?.notices ?? 0),
      facilityState: Number(bytesRow?.facilities ?? 0),
      signalPayload: Number(bytesRow?.payloads ?? 0),
    },
    fingerprints: await fingerprints(db),
  };
}

/**
 * A digest of every stored row of the three tables, in key order; `signal_payload` without its processing
 * time. Two runs over the same recordings must give the same digests.
 */
export async function fingerprints(db: Kysely<DB>): Promise<Record<string, string>> {
  const digest = async (query: ReturnType<typeof sql<{ digest: string | null }>>) =>
    (await query.execute(db)).rows[0]?.digest ?? "empty";
  return {
    trainNotice: await digest(sql<{ digest: string | null }>`
      /* place-lint reviewed: one digest of every row in key order, to compare two runs, no count */
      SELECT md5(string_agg(t::text, E'\\n' ORDER BY service_date, source_id, stop_key, notice_key, variant)) AS digest
        FROM train_notice t`),
    facilityState: await digest(sql<{ digest: string | null }>`
      SELECT md5(string_agg(f::text, E'\\n' ORDER BY equipment_number, observed_at)) AS digest
        FROM facility_state f`),
    signalPayload: await digest(sql<{ digest: string | null }>`
      SELECT md5(string_agg(concat_ws('|', raw_object_id, source_id, observed_at, producer, counts, error),
             E'\\n' ORDER BY raw_object_id)) AS digest
        FROM signal_payload`),
    noticeLink: await digest(sql<{ digest: string | null }>`
      SELECT md5(string_agg(l::text, E'\\n' ORDER BY service_date, source_id, stop_key)) AS digest
        FROM notice_link l`),
    noticeLinkReach: await digest(sql<{ digest: string | null }>`
      SELECT md5(string_agg(r::text, E'\\n' ORDER BY service_date, source_id, train_class)) AS digest
        FROM notice_link_reach r`),
  };
}
