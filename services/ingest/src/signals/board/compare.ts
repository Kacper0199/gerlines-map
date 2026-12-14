import type { Board, BoardRow } from "@gerlines/schema";
import { sameTrack } from "@gerlines/schema/platform";

/** A predicted time agrees when the two lie at most this far apart. */
export const PREDICTED_TOLERANCE_MS = 60_000;

export interface ListComparison {
  readonly iris: number;
  readonly openBoards: number;
  readonly matched: number;
  /** Matched pairs whose two rows lie at two stop places (no pair at the same one was left for them). */
  readonly crossStopPlace: number;
  /** Keys (category, train number and scheduled time) held by more than one row on a side. */
  readonly ambiguousKeys: number;
  readonly onlyIris: { readonly total: number; readonly cancelled: number };
  /** Split by whether the row's stop place is one the IRIS board reads. */
  readonly onlyOpenBoards: {
    readonly total: number;
    readonly cancelled: number;
    readonly atIrisStopPlace: number;
    readonly atOtherStopPlace: number;
  };
  /** Both predicted times within the tolerance, apart, or only one side with one. */
  readonly predicted: {
    readonly agree: number;
    readonly differ: number;
    readonly onlyIris: number;
    readonly onlyOpenBoards: number;
    readonly neither: number;
  };
  /** Of matched rows running on both sides: the best time (predicted, else scheduled) within the tolerance. */
  readonly bestTime: { readonly agree: number; readonly differ: number };
  /** The actual track (another sector of the same track agrees), when both name one. */
  readonly platform: {
    readonly agree: number;
    readonly differ: number;
    readonly irisMissing: number;
    readonly openBoardsMissing: number;
  };
  readonly cancelled: { readonly agree: number; readonly differ: number };
  /** Of rows cancelled on both sides: the same scope (stop or run). */
  readonly cancelledScope: { readonly agree: number; readonly differ: number };
  /**
   * The set of reason codes (neutral class applied) is equal on both sides, or differs: only one side gives any
   * reason, or both give reasons that are not the same set.
   */
  readonly reasons: {
    readonly equal: number;
    readonly differ: number;
    readonly onlyIris: number;
    readonly onlyOpenBoards: number;
  };
  /**
   * The served OpenBoards calls, in their order, are a subsequence of the served IRIS calls (`consistent`), are not
   * (`inconsistent`), or name a station the IRIS calls do not (`unnamed`).
   */
  readonly callsOrder: {
    readonly consistent: number;
    readonly inconsistent: number;
    readonly unnamed: number;
  };
}

/** A mismatch kept for reading: the train, its scheduled time and the two values, never a reason or message. */
export interface Mismatch {
  readonly list: "departures" | "arrivals";
  readonly kind: "only_iris" | "only_openboards" | "predicted" | "platform" | "cancelled";
  readonly train: string;
  readonly scheduledTime: string | null;
  readonly iris: string | null;
  readonly openBoards: string | null;
}

type Mutable<T> = { -readonly [K in keyof T]: Mutable<T[K]> };
type Tally = Mutable<ListComparison>;

const keyOf = (row: BoardRow): string =>
  `${row.train.category ?? "?"}|${row.train.number ?? "?"}|${row.scheduledTime ?? "?"}`;
const label = (row: BoardRow): string =>
  `${row.train.category ?? "?"} ${row.train.number ?? "?"}${row.train.line ? ` (${row.train.line})` : ""}`;
const ms = (iso: string | null): number | null => (iso === null ? null : Date.parse(iso));
const isCancelled = (row: BoardRow): boolean => row.state === "cancelled";
const served = (row: BoardRow): string[] =>
  row.calls.filter((call) => call.state !== "cancelled").map((call) => call.name);

function group(rows: readonly BoardRow[]): Map<string, BoardRow[]> {
  const groups = new Map<string, BoardRow[]>();
  for (const row of rows) groups.set(keyOf(row), [...(groups.get(keyOf(row)) ?? []), row]);
  return groups;
}

function isSubsequence(part: readonly string[], whole: readonly string[]): boolean {
  let at = 0;
  for (const name of whole) if (name === part[at]) at += 1;
  return at === part.length;
}

type Note = (
  kind: Mismatch["kind"],
  row: BoardRow,
  iris: string | null,
  open: string | null,
) => void;

function tallyTimes(tally: Tally, iris: BoardRow, open: BoardRow, note: Note): void {
  const a = ms(iris.predictedTime);
  const b = ms(open.predictedTime);
  if (a !== null && b !== null) {
    if (Math.abs(a - b) <= PREDICTED_TOLERANCE_MS) tally.predicted.agree += 1;
    else {
      tally.predicted.differ += 1;
      note("predicted", iris, iris.predictedTime, open.predictedTime);
    }
  } else if (a !== null) tally.predicted.onlyIris += 1;
  else if (b !== null) tally.predicted.onlyOpenBoards += 1;
  else tally.predicted.neither += 1;
  if (isCancelled(iris) || isCancelled(open)) return;
  const best = (row: BoardRow) => ms(row.predictedTime) ?? ms(row.scheduledTime) ?? 0;
  if (Math.abs(best(iris) - best(open)) <= PREDICTED_TOLERANCE_MS) tally.bestTime.agree += 1;
  else tally.bestTime.differ += 1;
}

function tallyPlatform(tally: Tally, iris: BoardRow, open: BoardRow, note: Note): void {
  const a = iris.platform.actual;
  const b = open.platform.actual;
  if (a === null) tally.platform.irisMissing += 1;
  else if (b === null) tally.platform.openBoardsMissing += 1;
  else if (sameTrack(a, b)) tally.platform.agree += 1;
  else {
    tally.platform.differ += 1;
    note("platform", iris, a, b);
  }
}

function tallyCancelled(tally: Tally, iris: BoardRow, open: BoardRow, note: Note): void {
  if (isCancelled(iris) !== isCancelled(open)) {
    tally.cancelled.differ += 1;
    note("cancelled", iris, iris.state, open.state);
    return;
  }
  tally.cancelled.agree += 1;
  if (!isCancelled(iris)) return;
  if (iris.cancelledScope === open.cancelledScope) tally.cancelledScope.agree += 1;
  else tally.cancelledScope.differ += 1;
}

function tallyPair(tally: Tally, iris: BoardRow, open: BoardRow, note: Note): void {
  tally.matched += 1;
  tallyTimes(tally, iris, open, note);
  tallyPlatform(tally, iris, open, note);
  tallyCancelled(tally, iris, open, note);
  const same =
    iris.reasons.length === open.reasons.length &&
    iris.reasons.every((reason) => open.reasons.includes(reason));
  if (same) tally.reasons.equal += 1;
  else if (open.reasons.length === 0) tally.reasons.onlyIris += 1;
  else if (iris.reasons.length === 0) tally.reasons.onlyOpenBoards += 1;
  else tally.reasons.differ += 1;
  const part = served(open);
  const whole = served(iris);
  if (!part.every((name) => whole.includes(name))) tally.callsOrder.unnamed += 1;
  else if (isSubsequence(part, whole)) tally.callsOrder.consistent += 1;
  else tally.callsOrder.inconsistent += 1;
}

const emptyTally = (iris: number, openBoards: number): Tally => ({
  iris,
  openBoards,
  matched: 0,
  crossStopPlace: 0,
  ambiguousKeys: 0,
  onlyIris: { total: 0, cancelled: 0 },
  onlyOpenBoards: { total: 0, cancelled: 0, atIrisStopPlace: 0, atOtherStopPlace: 0 },
  predicted: { agree: 0, differ: 0, onlyIris: 0, onlyOpenBoards: 0, neither: 0 },
  bestTime: { agree: 0, differ: 0 },
  platform: { agree: 0, differ: 0, irisMissing: 0, openBoardsMissing: 0 },
  cancelled: { agree: 0, differ: 0 },
  cancelledScope: { agree: 0, differ: 0 },
  reasons: { equal: 0, differ: 0, onlyIris: 0, onlyOpenBoards: 0 },
  callsOrder: { consistent: 0, inconsistent: 0, unnamed: 0 },
});

/**
 * Compares one list of an IRIS board and an OpenBoards board of the same station, instant and window. Rows match by
 * category, train number and scheduled time, at the same stop place first (`pairUp`); a row only on one side is
 * counted, an OpenBoards row split by whether IRIS reads its stop place. An IRIS row without plan has no number or
 * scheduled time, so it cannot match and counts as only IRIS, never as a disagreement.
 */
export function compareList(
  list: "departures" | "arrivals",
  irisRows: readonly BoardRow[],
  openRows: readonly BoardRow[],
  irisEvas: readonly number[],
  mismatches: Mismatch[],
): ListComparison {
  const tally = emptyTally(irisRows.length, openRows.length);
  const note: Note = (kind, row, iris, open) =>
    mismatches.push({
      list,
      kind,
      train: label(row),
      scheduledTime: row.scheduledTime,
      iris,
      openBoards: open,
    });
  const irisGroups = group(irisRows);
  const openGroups = group(openRows);
  for (const key of new Set([...irisGroups.keys(), ...openGroups.keys()])) {
    const rows = irisGroups.get(key) ?? [];
    const others = openGroups.get(key) ?? [];
    if (rows.length > 1 || others.length > 1) tally.ambiguousKeys += 1;
    const { pairs, onlyIris, onlyOpen } = pairUp(rows, others);
    for (const [row, other] of pairs) {
      if (row.eva !== other.eva) tally.crossStopPlace += 1;
      tallyPair(tally, row, other, note);
    }
    for (const row of onlyIris) tallyOnlyIris(tally, row, note);
    for (const row of onlyOpen) tallyOnlyOpenBoards(tally, row, irisEvas, note);
  }
  return tally;
}

/** Pairs the rows of one key: first those at the same stop place, then the rest in list order. */
export function pairUp(
  iris: readonly BoardRow[],
  open: readonly BoardRow[],
): { pairs: [BoardRow, BoardRow][]; onlyIris: BoardRow[]; onlyOpen: BoardRow[] } {
  const left = [...iris];
  const right = [...open];
  const pairs: [BoardRow, BoardRow][] = [];
  for (const row of [...left]) {
    const at = right.findIndex((other) => other.eva === row.eva);
    if (at < 0) continue;
    pairs.push([row, right.splice(at, 1)[0] as BoardRow]);
    left.splice(left.indexOf(row), 1);
  }
  while (left.length > 0 && right.length > 0) {
    pairs.push([left.shift() as BoardRow, right.shift() as BoardRow]);
  }
  return { pairs, onlyIris: left, onlyOpen: right };
}

function tallyOnlyIris(tally: Tally, row: BoardRow, note: Note): void {
  tally.onlyIris.total += 1;
  if (isCancelled(row)) tally.onlyIris.cancelled += 1;
  note("only_iris", row, row.predictedTime ?? row.scheduledTime, null);
}

function tallyOnlyOpenBoards(
  tally: Tally,
  row: BoardRow,
  irisEvas: readonly number[],
  note: Note,
): void {
  tally.onlyOpenBoards.total += 1;
  if (isCancelled(row)) tally.onlyOpenBoards.cancelled += 1;
  if (!irisEvas.includes(row.eva)) {
    tally.onlyOpenBoards.atOtherStopPlace += 1;
    return;
  }
  tally.onlyOpenBoards.atIrisStopPlace += 1;
  note("only_openboards", row, null, row.predictedTime ?? row.scheduledTime);
}

export interface BoardComparison {
  readonly departures: ListComparison;
  readonly arrivals: ListComparison;
  readonly mismatches: readonly Mismatch[];
}

export function compareBoards(iris: Board, openBoards: Board): BoardComparison {
  const mismatches: Mismatch[] = [];
  const evas = iris.station.evas;
  return {
    departures: compareList("departures", iris.departures, openBoards.departures, evas, mismatches),
    arrivals: compareList("arrivals", iris.arrivals, openBoards.arrivals, evas, mismatches),
    mismatches,
  };
}

type Counts = { readonly [key: string]: number | Counts };

function add(a: Counts, b: Counts): Counts {
  return Object.fromEntries(
    Object.entries(a).map(([key, value]) => {
      const other = b[key];
      if (typeof value === "number") return [key, value + (typeof other === "number" ? other : 0)];
      return [key, add(value, typeof other === "object" ? other : {})];
    }),
  );
}

/** Sums the counts of many comparisons, field by field. */
export function sumComparisons(items: readonly ListComparison[]): ListComparison {
  const total = items.reduce<Counts>(
    (sum, item) => add(sum, item as unknown as Counts),
    emptyTally(0, 0) as unknown as Counts,
  );
  return total as unknown as ListComparison;
}
