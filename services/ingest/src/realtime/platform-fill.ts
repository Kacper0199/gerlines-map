import type { DB } from "@gerlines/db";
import { type Kysely, sql } from "kysely";
import { parseIrisTimetable } from "../db-apis/iris.ts";
import { lacksTrack } from "./fold.ts";
import { IrisPlans, irisRecording } from "./iris.ts";
import { IrisPlatforms } from "./iris-platforms.ts";
import type { Matcher } from "./matcher.ts";
import type { StoredPayload } from "./payload-stream.ts";

const HOUR_MS = 3_600_000;
const ROWS_PER_UPDATE = 5_000;

/** Plan answers that can name a call of a service day: recorded from the noon before to the end of the next day. */
export function planWindow(day: string): { from: number; to: number } {
  const start = Date.parse(`${day}T00:00:00Z`);
  return { from: start - 12 * HOUR_MS, to: start + 48 * HOUR_MS };
}

/** The tracks the recorded plan answers name, matched to trip instances; unreadable answers are counted. */
export async function platformsFromPlans(
  payloads: AsyncIterable<StoredPayload>,
  matcher: Matcher,
): Promise<{ platforms: IrisPlatforms; answers: number; unreadable: number }> {
  const plans = new IrisPlans();
  const platforms = new IrisPlatforms(plans, matcher);
  let answers = 0;
  let unreadable = 0;
  for await (const { record, payload } of payloads) {
    const recording = irisRecording(record.source);
    if (recording?.endpoint !== "plan") continue;
    const observedAt = Date.parse(record.observedAt);
    answers += 1;
    try {
      const { stops } = parseIrisTimetable(payload, recording.eva, observedAt);
      platforms.learn(plans.add(stops, observedAt), observedAt);
    } catch {
      unreadable += 1;
    }
  }
  return { platforms, answers, unreadable };
}

export interface DayFill {
  readonly day: string;
  /** Rows at the stations and of the trains the plans name whose planned platform is missing or a stop number. */
  readonly candidates: number;
  readonly fillable: number;
  readonly fillableBySource: Readonly<Record<string, number>>;
  /** Rows written; 0 unless `apply` was set. */
  readonly written: number;
}

interface CandidateRow {
  readonly instance: string;
  readonly stop_index: number;
  readonly source_id: string;
  readonly place: string;
  readonly arrival: number | null;
  readonly departure: number | null;
  readonly platform: string | null;
  readonly dhid: string | null;
}

interface Fill extends CandidateRow {
  readonly track: string;
}

async function fillsOf(
  db: Kysely<DB>,
  platforms: IrisPlatforms,
  day: string,
): Promise<{ candidates: number; fills: Fill[] }> {
  const result = await sql<CandidateRow>`
    SELECT e.trip_instance_id::text AS instance, e.stop_index, e.source_id, e.stop_place_id::text AS place,
           extract(epoch FROM e.scheduled_arrival)::float8 AS arrival,
           extract(epoch FROM e.scheduled_departure)::float8 AS departure,
           e.platform_scheduled AS platform, p.dhid
      FROM stop_event e JOIN stop_place p USING (stop_place_id)
     WHERE e.service_date = ${day}::date
       AND e.stop_place_id = ANY(${platforms.placeIds()}::uuid[])
       AND e.trip_instance_id = ANY(${platforms.instanceIds()}::uuid[])`.execute(db);
  const candidates = result.rows.filter((row) => lacksTrack(row.platform, row.dhid));
  const fills = candidates.flatMap((row) => {
    const planned = row.departure ?? row.arrival;
    if (planned === null) return [];
    const call = { placeId: row.place, schedArr: row.arrival, schedDep: row.departure };
    const track = platforms.trackOf(row.instance, call, planned * 1000);
    return track === null || track === row.platform ? [] : [{ ...row, track }];
  });
  return { candidates: candidates.length, fills };
}

async function writeFills(db: Kysely<DB>, day: string, fills: readonly Fill[]): Promise<number> {
  await sql`SET LOCAL timescaledb.max_tuples_decompressed_per_dml_transaction = 0`.execute(db);
  let written = 0;
  for (let start = 0; start < fills.length; start += ROWS_PER_UPDATE) {
    const part = fills.slice(start, start + ROWS_PER_UPDATE);
    const result = await sql`
      UPDATE stop_event e SET platform_scheduled = u.track
        FROM unnest(${part.map((row) => row.instance)}::uuid[], ${part.map((row) => row.stop_index)}::smallint[],
                    ${part.map((row) => row.source_id)}::text[], ${part.map((row) => row.platform)}::text[],
                    ${part.map((row) => row.track)}::text[])
             AS u (instance, stop_index, source_id, platform, track)
       WHERE e.service_date = ${day}::date AND e.trip_instance_id = u.instance
         AND e.stop_index = u.stop_index AND e.source_id = u.source_id
         AND e.platform_scheduled IS NOT DISTINCT FROM u.platform`.execute(db);
    written += Number(result.numAffectedRows ?? 0n);
  }
  return written;
}

/**
 * Fills the planned platforms of one service day's stored stop events from the IRIS plan (D-120), in one transaction:
 * only where the row has none or a stop number, and only a plan recorded by the call's planned time. Counts alone
 * unless `apply` is set; nothing but `platform_scheduled` is written.
 */
export async function fillDay(
  db: Kysely<DB>,
  platforms: IrisPlatforms,
  day: string,
  apply: boolean,
): Promise<DayFill> {
  return db.transaction().execute(async (trx) => {
    const { candidates, fills } = await fillsOf(trx, platforms, day);
    const fillableBySource: Record<string, number> = {};
    for (const { source_id: source } of fills) {
      fillableBySource[source] = (fillableBySource[source] ?? 0) + 1;
    }
    const written = apply ? await writeFills(trx, day, fills) : 0;
    return { day, candidates, fillable: fills.length, fillableBySource, written };
  });
}
