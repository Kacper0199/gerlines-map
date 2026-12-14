import { normalizeTrainNumber } from "@gerlines/schema/ids";

const MINUTE_MS = 60_000;

export interface NamedCall {
  readonly trainNumber: string | null;
  /** Epoch milliseconds. */
  readonly scheduled: number | null;
}

/**
 * Whether two sources mean the same call at one station: the same train number and planned times at most a minute
 * apart. The rule by which an OpenBoards row or a leg of the router finds its train in our timetable.
 */
export function sameCall(a: NamedCall, b: NamedCall): boolean {
  const number = normalizeTrainNumber(a.trainNumber);
  return (
    number !== null &&
    number === normalizeTrainNumber(b.trainNumber) &&
    a.scheduled !== null &&
    b.scheduled !== null &&
    Math.abs(a.scheduled - b.scheduled) <= MINUTE_MS
  );
}
