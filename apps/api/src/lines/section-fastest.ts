import type { DB } from "@gerlines/db";
import {
  SECTION_DAYS,
  SECTION_FASTEST_RUNS,
  SECTION_MIN_RUNS,
  SECTION_PLAUSIBLE_SHARE,
  type SectionFastest,
} from "@gerlines/schema/section-speed";
import { type Kysely, sql } from "kysely";
import { profileSpan } from "./profile.ts";

export interface SectionRuns {
  /** Distinct runs with a plausible time, the slowest source of a run counted. */
  readonly runs: number;
  readonly days: number;
  /** The run time `SECTION_FASTEST_RUNS` runs reached; null when there are fewer. */
  readonly runSeconds: number | null;
  readonly sourceIds: readonly string[];
}

/** The runs recorded between two stops on the days of the span, as known at `at`. */
export async function readSectionRuns(
  db: Kysely<DB>,
  from: string,
  to: string,
  span: { readonly from: string; readonly to: string; readonly at: Date },
): Promise<SectionRuns> {
  const found = await sql<{
    runs: number;
    days: number;
    run_s: number | null;
    sources: string[] | null;
  }>`
    WITH legs AS MATERIALIZED (
      SELECT s.trip_instance_id, s.service_date, s.source_id, s.run_act_s
        FROM segment_obs s
       WHERE s.service_date BETWEEN ${span.from}::date AND ${span.to}::date
         AND s.from_stop_place_id = ${from}::uuid AND s.to_stop_place_id = ${to}::uuid
         AND s.observed_at <= ${span.at}
         AND s.run_act_s > 0 AND s.run_act_s >= ${SECTION_PLAUSIBLE_SHARE}::float8 * s.run_sched_s
    ),
    runs AS (
      SELECT trip_instance_id, min(service_date) AS day, max(run_act_s) AS run_s FROM legs GROUP BY trip_instance_id
    )
    SELECT count(*)::int AS runs, count(DISTINCT day)::int AS days,
           (SELECT r.run_s FROM runs r ORDER BY r.run_s OFFSET ${SECTION_FASTEST_RUNS - 1} LIMIT 1) AS run_s,
           (SELECT array_agg(DISTINCT source_id) FROM legs) AS sources
      FROM runs`.execute(db);
  const row = found.rows[0];
  return {
    runs: row?.runs ?? 0,
    days: row?.days ?? 0,
    runSeconds: row?.run_s ?? null,
    sourceIds: row?.sources ?? [],
  };
}

export const sectionSpan = (serviceDate: string) => profileSpan(serviceDate, SECTION_DAYS);

export function sectionFastest(
  section: { readonly from: string; readonly to: string },
  atMs: number,
  span: { readonly from: string; readonly to: string },
  read: SectionRuns,
): SectionFastest {
  return {
    ...section,
    at: new Date(atMs).toISOString(),
    days: { ...span, observed: read.days },
    runs: read.runs,
    minRuns: SECTION_MIN_RUNS,
    reachedBy: SECTION_FASTEST_RUNS,
    runSeconds: read.runs >= SECTION_MIN_RUNS ? read.runSeconds : null,
  };
}
