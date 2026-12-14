import type { DB } from "@gerlines/db";
import { addDays } from "@gerlines/schema/service-day";
import { type Kysely, sql } from "kysely";
import { parseIrisTimetable } from "../db-apis/iris.ts";
import { IRIS_SOURCE, irisRecording } from "../realtime/iris.ts";
import { Matcher } from "../realtime/matcher.ts";
import { compareRecords, payloadsInOrder, recordsInWindow } from "../realtime/payload-stream.ts";
import type { Timetable } from "../realtime/timetable.ts";
import { TIMETABLE_SOURCE } from "../realtime/timetable-load.ts";
import { applyLinks, lockNoticeDays, refreshReach, upsertLinks } from "./link-store.ts";
import { LinkBook, type LinkOutcome, type LinkRow } from "./notice-links.ts";
import { recordedSignalSources } from "./parse-days.ts";

const HOUR_MS = 3_600_000;
/** Change answers read before a day's first hour: a trip that starts after midnight is often named before it. */
const CHANGES_BEFORE_H = 6;
/** Plan answers read before a day: plans are fetched for the hours ahead. */
const PLANS_BEFORE_H = 24;
/** Answers read after a day: a trip that starts late runs into the next morning. */
const AFTER_H = 32;

export interface LinkOptions {
  readonly root: string;
  /** First and last IRIS start date (`YYYY-MM-DD`, both included). */
  readonly from: string;
  readonly to: string;
  /** The matcher of a day's own timetable versions; null when none is loaded, and the day is left as it is. */
  readonly matcherFor: (day: string) => Promise<Matcher | null>;
}

export interface DayReport {
  readonly day: string;
  /** Why the day was left as it was; absent when it was linked. */
  readonly skipped?: "no_timetable";
  readonly payloads: number;
  readonly failedPayloads: number;
  readonly trips: number;
  readonly stops: Readonly<Record<LinkOutcome, number>>;
  readonly linkedByMethod: Readonly<Record<string, number>>;
  readonly contestedBy: Readonly<Record<string, number>>;
  readonly unmatchedBy: Readonly<Record<string, number>>;
  readonly withCompetitors: number;
  readonly rowsChanged: number;
  readonly noticesChanged: number;
}

function days(from: string, to: string): string[] {
  const list: string[] = [];
  for (let day = from; day <= to; day = addDays(day, 1)) list.push(day);
  return list;
}

function emptyReport(day: string): DayReport {
  return {
    day,
    payloads: 0,
    failedPayloads: 0,
    trips: 0,
    stops: { linked: 0, contested: 0, unplaced: 0, unmatched: 0 },
    linkedByMethod: {},
    contestedBy: {},
    unmatchedBy: {},
    withCompetitors: 0,
    rowsChanged: 0,
    noticesChanged: 0,
  };
}

/**
 * The matcher of each IRIS start date: the two newest timetable versions published by that day, loaded once while a
 * run of days reads the same ones, so no day is matched against a version that does not run on it. Null for a day
 * no loaded version covers. The earlier matcher is let go before the next versions load, so only one set is held.
 */
export function dayMatchers(
  versionsFor: (day: string) => Promise<readonly number[]>,
  load: (ids: readonly number[]) => Promise<Timetable[]>,
): (day: string) => Promise<Matcher | null> {
  let held: { key: string; matcher: Matcher } | null = null;
  return async (day) => {
    const ids = [...(await versionsFor(day))].sort((a, b) => a - b);
    if (ids.length === 0) return null;
    const key = ids.join(",");
    if (held?.key !== key) {
      held = null;
      held = { key, matcher: new Matcher(await load(ids)) };
    }
    return held.matcher;
  };
}

/** The two newest loaded timetable versions published on or before `day`, as the realtime replay reads them. */
export async function timetableVersionsFor(db: Kysely<DB>, day: string): Promise<number[]> {
  const result = await sql<{ id: number }>`
    SELECT feed_version_id AS id FROM feed_version
     WHERE source_id = ${TIMETABLE_SOURCE} AND status = 'loaded' AND published_on <= ${day}::date
     ORDER BY published_on DESC, feed_version_id DESC LIMIT 2`.execute(db);
  return result.rows.map((row) => row.id);
}

function tally(
  rows: readonly LinkRow[],
  pick: (row: LinkRow) => string | null,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of rows) {
    const key = pick(row);
    if (key !== null) counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/**
 * The link pass of ADR-0015 over recorded IRIS answers, one IRIS start date at a time: folds the change and plan
 * answers around the day in observation order, matches each trip that starts on it once with `matcher` for every
 * category, writes one link row per IRIS stop, and lets the notices of the day take their links and the day's reach
 * be counted again, in one transaction per day. Answers are read from the recording files only. A second pass over
 * the same answers changes no row; a pass after more answers arrived updates what they change.
 */
export async function linkRecordedDays(
  db: Kysely<DB>,
  options: LinkOptions,
  log: (line: string) => void = () => {},
): Promise<DayReport[]> {
  const sources = await recordedSignalSources(options.root);
  const reports: DayReport[] = [];
  for (const day of days(options.from, options.to)) {
    const matcher = await options.matcherFor(day);
    if (!matcher) {
      const report = { ...emptyReport(day), skipped: "no_timetable" as const };
      log(JSON.stringify(report));
      reports.push(report);
      continue;
    }
    const start = Date.parse(`${day}T00:00:00Z`);
    const changes = await recordsInWindow(
      options.root,
      sources.fchg,
      start - CHANGES_BEFORE_H * HOUR_MS,
      start + AFTER_H * HOUR_MS,
    );
    const plans = await recordsInWindow(
      options.root,
      sources.plan,
      start - PLANS_BEFORE_H * HOUR_MS,
      start + AFTER_H * HOUR_MS,
    );
    const records = [...changes.wanted, ...plans.wanted]
      .filter((record) => record.status === 200 && record.object)
      .sort(compareRecords);
    const bySegment = new Map([...changes.bySegment, ...plans.bySegment]);
    const book = new LinkBook();
    let payloads = 0;
    let failedPayloads = 0;
    for await (const { record, payload } of payloadsInOrder(options.root, records, bySegment)) {
      const recording = irisRecording(record.source);
      if (!recording) continue;
      const at = Date.parse(record.observedAt);
      try {
        book.add(parseIrisTimetable(payload, recording.eva, at).stops, at);
        payloads += 1;
      } catch {
        failedPayloads += 1;
      }
    }
    matcher.dropBefore(addDays(day, -1));
    const trips = book.tripsStartingOn(new Set([day]));
    const rows = trips.flatMap((tripId) => book.link(matcher, tripId));
    const written = await db.transaction().execute(async (trx) => {
      await lockNoticeDays(trx, [day]);
      await sql`LOCK TABLE cause_map IN SHARE MODE`.execute(trx);
      const rowsChanged = await upsertLinks(trx, IRIS_SOURCE, rows);
      const noticesChanged = await applyLinks(trx, IRIS_SOURCE, [day]);
      await refreshReach(trx, IRIS_SOURCE, [day]);
      return { rowsChanged, noticesChanged };
    });
    const report: DayReport = {
      day,
      payloads,
      failedPayloads,
      trips: trips.length,
      stops: {
        linked: 0,
        contested: 0,
        unplaced: 0,
        unmatched: 0,
        ...tally(rows, (row) => row.outcome),
      },
      linkedByMethod: tally(rows, (row) => (row.outcome === "linked" ? row.method : null)),
      contestedBy: tally(rows, (row) => (row.outcome === "contested" ? row.reason : null)),
      unmatchedBy: tally(rows, (row) => (row.outcome === "unmatched" ? row.reason : null)),
      withCompetitors: rows.filter((row) => row.competitors > 0).length,
      ...written,
    };
    log(JSON.stringify(report));
    reports.push(report);
  }
  return reports;
}
