import type { BoardRow } from "@gerlines/schema";
import { sameTrack } from "@gerlines/schema/platform";
import { CAUSE_CODES } from "../causes.ts";

/** IRIS numbers stops it adds to a trip from 100 on. */
const ADDED_INDEX_FROM = 100;

const tripOf = (stopId: string): string => stopId.replace(/-\d{1,4}$/, "");
const indexOf = (stopId: string): number => Number(/-(\d{1,4})$/.exec(stopId)?.[1] ?? -1);

const ORDER = new Map(CAUSE_CODES.map((cause, index) => [cause.code, index]));
const union = (a: readonly string[], b: readonly string[]): string[] =>
  [...new Set([...a, ...b])].sort((x, y) => (ORDER.get(x) ?? 0) - (ORDER.get(y) ?? 0));

/** The moved call as one row: where it stops now (the added stop), with the scheduled platform it had before. */
function merged(cancelled: BoardRow, added: BoardRow): BoardRow {
  const scheduled = cancelled.platform.scheduled;
  const actual = added.platform.actual;
  const changed = scheduled === null || actual === null ? null : !sameTrack(scheduled, actual);
  const callsChanged = added.calls.some(
    (call) => call.state === "added" || call.state === "cancelled",
  );
  const scheduledTime = cancelled.scheduledTime ?? added.scheduledTime;
  return {
    ...added,
    scheduledTime,
    delaySeconds:
      scheduledTime === null || added.predictedTime === null
        ? null
        : Math.round((Date.parse(added.predictedTime) - Date.parse(scheduledTime)) / 1000),
    platform: { scheduled, actual, changed },
    state: changed === true || callsChanged ? "changed" : "scheduled",
    cancelledScope: null,
    cancelledAt: null,
    reasons: union(cancelled.reasons, added.reasons),
    notes: union(cancelled.notes, added.notes),
    planMissing: cancelled.planMissing && added.planMissing,
    repeatedHour: cancelled.repeatedHour || added.repeatedHour,
    knownAt: [cancelled.knownAt, added.knownAt].sort()[1] ?? added.knownAt,
  };
}

/**
 * Rows of one list with each moved call folded: IRIS moves a call between two station numbers of one station by
 * cancelling the planned stop and adding a stop (index 100 or more) to the same trip at the same scheduled time
 * (RE 4267 at Frankfurt(M) Flughafen on 2026-11-11: cancelled at 8070004 Regio 1, added at 8070003 platform 5). A
 * running train must not also appear as cancelled, so the two become one row on the added stop.
 */
export function foldMoved(rows: readonly BoardRow[]): { rows: BoardRow[]; moved: number } {
  return foldMovedBy(rows, tripOf, (row) => indexOf(row.stopId) >= ADDED_INDEX_FROM);
}

/**
 * The same fold for any source: `trip` names the run a row belongs to, `addedStop` whether an added row is a stop
 * the feed added to that run. OpenBoards moves a call the same way (a München S1 arrival cancelled at Hbf tief and
 * added at Hbf under one journey), where the two rows also lie at two station numbers.
 */
export function foldMovedBy(
  rows: readonly BoardRow[],
  trip: (stopId: string) => string,
  addedStop: (row: BoardRow, cancelled: BoardRow) => boolean,
): { rows: BoardRow[]; moved: number } {
  const cancelled = new Map<string, BoardRow>();
  for (const row of rows) {
    if (row.state !== "cancelled" || row.scheduledTime === null) continue;
    cancelled.set(`${trip(row.stopId)}|${row.scheduledTime}`, row);
  }
  const used = new Set<string>();
  const out: BoardRow[] = [];
  for (const row of rows) {
    const key = `${trip(row.stopId)}|${row.scheduledTime}`;
    const match = cancelled.get(key);
    const moved =
      row.state === "added" &&
      match !== undefined &&
      addedStop(row, match) &&
      match.stopId !== row.stopId &&
      !used.has(match.stopId);
    if (moved && match) {
      used.add(match.stopId);
      out.push(merged(match, row));
    } else out.push(row);
  }
  return { rows: out.filter((row) => !used.has(row.stopId)), moved: used.size };
}
