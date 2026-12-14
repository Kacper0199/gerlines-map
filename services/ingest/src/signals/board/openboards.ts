import {
  BOARD_COVERAGE_REASONS,
  BOARD_DISRUPTION_EFFECTS,
  type Board,
  type BoardCall,
  type BoardCoverageReason,
  type BoardDisruption,
  type BoardRelatedTrain,
  BoardRow,
  type BoardSourceAnswer,
  OPENBOARDS_BOARD_SOURCE,
} from "@gerlines/schema";
import { sameTrack } from "@gerlines/schema/platform";
import type { OpenBoardsAnswer, OpenBoardsEntry } from "../../db-apis/openboards/answer.ts";
import type { OpenBoardsList } from "../../db-apis/openboards/client.ts";
import { IRIS_EVA_ALIASES } from "../../realtime/iris.ts";
import { causeCode, isNeutral, NEUTRAL_CAUSE, openBoardsRisCause } from "../causes.ts";
import { byCauseOrder, FRESH_S, MAX_AGE_S, rowTime, withoutReplaced } from "./assemble.ts";
import { heldOf } from "./coverage.ts";
import { disruptionCause } from "./disruption-cause.ts";
import { foldMovedBy } from "./moved.ts";
import { utcIso } from "./time.ts";

/** One list's call: the answer when one arrived and kept the contract, with the status and time of the fetch. */
export interface OpenBoardsListInput {
  readonly list: OpenBoardsList;
  readonly status: number | null;
  readonly fetchedAt: number | null;
  readonly answer: OpenBoardsAnswer | null;
  readonly maxEntriesPerTransportType: number;
  /** The `maxViaStops` the request asked for: it tells which via stops the answer gives in running order. */
  readonly maxViaStops: number;
}

export interface OpenBoardsBoardInput {
  readonly eva: number;
  /** The instant the board is as known at (epoch ms): the last answer arrived at or before it. */
  readonly at: number;
  readonly from: number;
  readonly minutes: number;
  readonly departures: OpenBoardsListInput;
  readonly arrivals: OpenBoardsListInput;
}

const EVA = /^\d{7}$/;

const JOURNEY_TYPES: Readonly<Record<string, NonNullable<BoardRow["journeyType"]>>> = {
  REGULAR: "regular",
  REPLACEMENT: "replacement",
  RELIEF: "relief",
  EXTRA: "extra",
};

const EFFECTS = new Set<string>(BOARD_DISRUPTION_EFFECTS);

/**
 * One message as the board reads it, its cause already decided: a RIS cause code or quality deviation through the
 * IRIS code map (`null` for a code that names no cause), a disruption through `disruptionCause` (its texts read in
 * memory and dropped here), a note as a withheld text, an attribute as nothing.
 */
type Message =
  | { readonly kind: "code"; readonly cause: string | null }
  | {
      readonly kind: "disruption";
      readonly cause: string;
      readonly effect: string;
      readonly priority: number | null;
    }
  | { readonly kind: "text" }
  | { readonly kind: "attribute" };

function messageIndex(answer: OpenBoardsAnswer): Map<number, Message[]> {
  const index = new Map<number, Message[]>();
  const put = (id: number, message: Message) => index.set(id, [...(index.get(id) ?? []), message]);
  const { messages } = answer;
  for (const item of [
    ...(messages.risCauseCodes ?? []),
    ...(messages.risQualityDeviations ?? []),
  ]) {
    put(item.messageID, { kind: "code", cause: openBoardsRisCause(item.code) });
  }
  for (const item of messages.disruptions ?? []) {
    put(item.messageID, {
      kind: "disruption",
      cause: disruptionCause(item.cause, item.descriptions ?? []),
      effect: item.effect,
      priority:
        item.displayPriority !== undefined && item.displayPriority >= 0
          ? item.displayPriority
          : null,
    });
  }
  for (const item of messages.notes ?? []) put(item.messageID, { kind: "text" });
  for (const item of messages.attributes ?? []) put(item.messageID, { kind: "attribute" });
  return index;
}

const neutralMessage = (message: Message): boolean =>
  (message.kind === "code" || message.kind === "disruption") && isNeutral(message.cause);

interface Signals {
  readonly reasons: string[];
  readonly notes: string[];
  readonly disruptions: BoardDisruption[];
  readonly withheldTexts: number;
}

/**
 * Reasons, notes and disruptions of one entry from its messages, as cause codes only. A neutral cause gives the
 * neutral reason and nothing else of its message, and when two messages share an id and one is neutral, nothing else
 * of the other either. A known cause of a disruption keeps its effect and priority. Texts of notes and of disruptions
 * with a known cause are counted, never kept; a row with the neutral reason counts none, so the count cannot tell
 * which kind of message made it neutral (D-086 (1)). Service attributes are left out.
 */
interface Gathered {
  readonly reasons: Set<string>;
  readonly notes: Set<string>;
  readonly disruptions: Map<string, BoardDisruption>;
  withheldTexts: number;
}

/** One message with no neutral message under its id: its cause, its effect and priority, its text counted. */
function gather(message: Message, into: Gathered): void {
  if (message.kind === "attribute") return;
  if (message.kind === "text") {
    into.withheldTexts += 1;
    return;
  }
  const { cause } = message;
  if (cause === null) return;
  if (causeCode(cause)?.family === "quality") into.notes.add(cause);
  else into.reasons.add(cause);
  if (message.kind !== "disruption") return;
  into.withheldTexts += 1;
  const effect = message.effect.toLowerCase();
  if (causeCode(cause) === undefined || !EFFECTS.has(effect)) return;
  const disruption = {
    cause,
    effect: effect as BoardDisruption["effect"],
    priority: message.priority,
  };
  into.disruptions.set(`${cause}|${effect}|${message.priority}`, disruption);
}

const byPriority = (a: BoardDisruption, b: BoardDisruption): number =>
  (a.priority ?? Number.POSITIVE_INFINITY) - (b.priority ?? Number.POSITIVE_INFINITY) ||
  byCauseOrder(a.cause, b.cause) ||
  a.effect.localeCompare(b.effect);

function signalsOf(entry: OpenBoardsEntry, index: ReadonlyMap<number, Message[]>): Signals {
  const into: Gathered = {
    reasons: new Set(),
    notes: new Set(),
    disruptions: new Map(),
    withheldTexts: 0,
  };
  for (const id of new Set(entry.messages ?? [])) {
    const messages = index.get(id) ?? [];
    if (messages.some(neutralMessage)) into.reasons.add(NEUTRAL_CAUSE);
    else for (const message of messages) gather(message, into);
  }
  return {
    reasons: [...into.reasons].sort(byCauseOrder),
    notes: [...into.notes].sort(byCauseOrder),
    disruptions: [...into.disruptions.values()].sort(byPriority),
    withheldTexts: into.reasons.has(NEUTRAL_CAUSE) ? 0 : into.withheldTexts,
  };
}

type TransportRef = OpenBoardsEntry["continuesFrom"][number];

function relatedOf(entry: OpenBoardsEntry): BoardRelatedTrain[] {
  const groups: [BoardRelatedTrain["relation"], readonly TransportRef[] | undefined][] = [
    ["replaced_by", entry.replacedBy],
    ["replacement_for", entry.replacementFor],
    ["relief_by", entry.reliefBy],
    ["relief_for", entry.reliefFor],
    ["travels_with", entry.travelsWith],
    ["continues_from", entry.continuesFrom],
    ["continues_as", entry.continuesAs],
  ];
  return groups
    .flatMap(([relation, refs]) =>
      (refs ?? []).map((ref) => ({
        relation,
        category: ref.category,
        number: String(ref.journeyNumber),
        line: ref.line?.name ?? null,
      })),
    )
    .slice(0, 20);
}

type Via = NonNullable<OpenBoardsEntry["transport"]["via"]>[number];

/**
 * The via stops whose running position the answer shows. It lists the stops nearest first up to `maxViaStops` plain
 * stops, and then every added or cancelled stop it left out, whose position it does not show; those are dropped. When
 * fewer plain stops than the limit are listed, the list is the whole rest of the run and every stop is kept.
 */
export function viaInOrder(via: readonly Via[], maxViaStops: number): Via[] {
  const sorted = [...via].sort((a, b) => a.displayPriority - b.displayPriority);
  let plain = 0;
  const kept: Via[] = [];
  for (const stop of sorted) {
    if (plain >= maxViaStops) break;
    kept.push(stop);
    if (!stop.cancelled && !stop.additional) plain += 1;
  }
  return plain >= maxViaStops ? kept : sorted;
}

/**
 * The calls in running order. OpenBoards lists a departure's via stops nearest first, which is running order, and an
 * arrival's nearest first too, which is the reverse of it. An added stop taken back (added and cancelled) is cancelled.
 */
function callsOf(
  entry: OpenBoardsEntry,
  list: OpenBoardsList,
  names: ReadonlyMap<string, string>,
  maxViaStops: number,
): BoardCall[] {
  const via = viaInOrder(entry.transport.via ?? [], maxViaStops);
  const calls = via.flatMap((stop): BoardCall[] => {
    const name = names.get(stop.evaNumber);
    if (!name) return [];
    const state = stop.cancelled ? "cancelled" : stop.additional ? "added" : "scheduled";
    return [{ name, state }];
  });
  return list === "arrivals" ? calls.reverse() : calls;
}

function platformOf(entry: OpenBoardsEntry): BoardRow["platform"] {
  const scheduled = entry.platformSchedule?.name ?? null;
  const actual = entry.platform?.name ?? null;
  return {
    scheduled,
    actual: actual ?? scheduled,
    changed: actual === null ? false : scheduled === null ? null : !sameTrack(actual, scheduled),
  };
}

function stateOf(
  entry: OpenBoardsEntry,
  list: OpenBoardsList,
  platformChanged: boolean | null,
): BoardRow["state"] {
  if (entry.cancelled) return "cancelled";
  if (entry.additional) return "added";
  const viaChanged = (entry.transport.via ?? []).some((stop) => stop.cancelled || stop.additional);
  const endChanged =
    list === "departures"
      ? entry.journeyInfo.differingDestination !== undefined
      : entry.journeyInfo.differingOrigin !== undefined;
  return platformChanged === true || viaChanged || endChanged ? "changed" : "scheduled";
}

interface Window {
  readonly from: number;
  readonly to: number;
}

const inside = (at: number | null, window: Window): boolean =>
  at !== null && at >= window.from && at < window.to;

/** A cancelled call and a call at its timetable time (`timeType` SCHEDULE) have no predicted time. */
function timesOf(entry: OpenBoardsEntry): { scheduled: number; predicted: number | null } {
  const scheduled = Date.parse(entry.timeSchedule);
  const plain = entry.cancelled === true || entry.timeType === "SCHEDULE";
  return { scheduled, predicted: plain ? null : Date.parse(entry.time) };
}

/** Departures: the end the train still runs to, else the scheduled one; arrivals: the start, likewise. */
function endOf(entry: OpenBoardsEntry, list: OpenBoardsList, names: ReadonlyMap<string, string>) {
  const info = entry.journeyInfo;
  const end =
    list === "departures"
      ? (info.differingDestination ?? info.destination)
      : (info.differingOrigin ?? info.origin);
  return names.get(end.evaNumber) ?? null;
}

function cancelledScopeOf(entry: OpenBoardsEntry): BoardRow["cancelledScope"] {
  if (entry.cancelled !== true) return null;
  return entry.journeyInfo.journeyCancelled ? "run" : "stop";
}

function rowOf(
  entry: OpenBoardsEntry,
  input: OpenBoardsListInput & { answer: OpenBoardsAnswer; fetchedAt: number },
  index: ReadonlyMap<number, Message[]>,
  window: Window,
): BoardRow | null {
  const { scheduled, predicted } = timesOf(entry);
  if (!inside(scheduled, window) && !inside(predicted, window)) return null;
  const { list, answer } = input;
  const platform = platformOf(entry);
  const signals = signalsOf(entry, index);
  const info = entry.journeyInfo;
  return {
    stopId: `${entry.journeyId}/${entry.entryId}`,
    eva: Number(entry.evaNumber),
    train: {
      category: entry.transport.category,
      number: String(entry.transport.journeyNumber),
      line: entry.transport.line?.name ?? null,
      filter: null,
    },
    scheduledTime: utcIso(scheduled),
    predictedTime: predicted === null ? null : utcIso(predicted),
    delaySeconds: predicted === null ? null : Math.round((predicted - scheduled) / 1000),
    platform,
    state: stateOf(entry, list, platform.changed),
    cancelledScope: cancelledScopeOf(entry),
    cancelledAt: null,
    destinationOrOrigin: endOf(entry, list, answer.names),
    calls: callsOf(entry, list, answer.names, input.maxViaStops),
    reasons: signals.reasons,
    notes: signals.notes,
    planMissing: entry.additional === true,
    repeatedHour: false,
    knownAt: utcIso(input.fetchedAt),
    timeSource: predicted === null ? null : entry.timeType === "REAL" ? "real" : "preview",
    callsComplete: false,
    journeyType: JOURNEY_TYPES[info.type] ?? null,
    related: relatedOf(entry),
    replacementVehicle: entry.transport.replacementTransport?.realType ?? null,
    disruptions: signals.disruptions,
    withheldTexts: signals.withheldTexts,
  };
}

interface ListResult {
  readonly rows: BoardRow[];
  readonly hidden: number;
  readonly replaced: number;
  readonly moved: number;
  readonly answer: BoardSourceAnswer;
}

/**
 * Vehicles that are not trains. One rule for a rail replacement bus and every other road or other vehicle: listed when
 * it stops at one of the station's own numbers (the requested EVA and the platform areas IRIS folds into it), as IRIS
 * lists replacement buses there; counted (`nonRailEntries`) and not listed at any other stop place of the transfer
 * area, whose number says nothing reliable about the station (some bus stops have seven digits, most six).
 */
const NON_RAIL = new Set(["BUS", "SHUTTLE", "TRAM", "SUBWAY", "FERRY", "FLIGHT"]);

export const isNonRail = (entry: OpenBoardsEntry): boolean =>
  NON_RAIL.has(entry.transport.type) ||
  NON_RAIL.has(entry.transport.replacementTransport?.realType ?? "");

/** The station's own numbers: the requested EVA and the platform areas (meta EVAs) IRIS folds into it. */
export function ownEvas(eva: number): Set<string> {
  const metas = [...IRIS_EVA_ALIASES].filter(([, main]) => main === eva).map(([meta]) => meta);
  return new Set([eva, ...metas].map(String));
}

/** A row with the neutral reason keeps no text count and no disruption, whichever of its calls they came from. */
const neutralClean = (row: BoardRow): BoardRow =>
  row.reasons.includes(NEUTRAL_CAUSE) ? { ...row, withheldTexts: 0, disruptions: [] } : row;

const journeyOf = (stopId: string): string => stopId.split("/")[0] ?? stopId;

interface Counts {
  nonRail: number;
  nonEva: number;
  invalid: number;
}

function summaryOf(input: OpenBoardsListInput, counts: Counts): BoardSourceAnswer {
  const { answer, fetchedAt } = input;
  const found = answer !== null && fetchedAt !== null;
  return {
    list: input.list,
    fetchedAt: found ? utcIso(fetchedAt) : null,
    status: input.status,
    held: found ? heldOf(answer.entries.length) : "not_recorded",
    entries: found ? answer.entries.length : null,
    consideredStopPlaces: found ? [...answer.consideredStopPlaces] : [],
    truncatedTransportTypes: found ? [...answer.truncatedTransportTypes] : [],
    maxEntriesPerTransportType: input.maxEntriesPerTransportType,
    nonRailEntries: counts.nonRail,
    nonEvaEntries: counts.nonEva,
    invalidEntries: counts.invalid,
  };
}

/** What becomes of one entry: a row, a count, or nothing when it lies outside the window. */
function outcomeOf(
  entry: OpenBoardsEntry,
  input: OpenBoardsListInput & { answer: OpenBoardsAnswer; fetchedAt: number; own: Set<string> },
  index: ReadonlyMap<number, Message[]>,
  window: Window,
): BoardRow | keyof Counts | "hidden" | null {
  if (isNonRail(entry) && !input.own.has(entry.evaNumber)) return "nonRail";
  if (!EVA.test(entry.evaNumber)) return "nonEva";
  const row = rowOf(entry, input, index, window);
  if (!row) return null;
  if (!BoardRow.safeParse(row).success) return "invalid";
  return entry.noPassengerChange ? "hidden" : row;
}

function listOf(input: OpenBoardsListInput, window: Window, own: Set<string>): ListResult {
  const { answer, fetchedAt } = input;
  const counts: Counts = { nonRail: 0, nonEva: 0, invalid: 0 };
  if (!answer || fetchedAt === null) {
    return { rows: [], hidden: 0, replaced: 0, moved: 0, answer: summaryOf(input, counts) };
  }
  const index = messageIndex(answer);
  const rows: BoardRow[] = [];
  let hidden = 0;
  const read = { ...input, answer, fetchedAt, own };
  for (const entry of answer.entries) {
    const outcome = outcomeOf(entry, read, index, window);
    if (outcome === "nonRail" || outcome === "nonEva" || outcome === "invalid")
      counts[outcome] += 1;
    else if (outcome === "hidden") hidden += 1;
    else if (outcome !== null) rows.push(outcome);
  }
  const moved = foldMovedBy(rows, journeyOf, (added, cancelled) => added.eva !== cancelled.eva);
  const kept = withoutReplaced(moved.rows.map(neutralClean));
  const order = (a: BoardRow, b: BoardRow) =>
    rowTime(a) - rowTime(b) || a.stopId.localeCompare(b.stopId);
  return {
    rows: kept.rows.sort(order),
    hidden,
    replaced: kept.replaced,
    moved: moved.moved,
    answer: summaryOf(input, counts),
  };
}

function coverageOf(eva: number, lists: readonly OpenBoardsListInput[]): Board["coverage"] {
  const found = new Set<BoardCoverageReason>();
  const answered = lists.filter((item) => item.answer !== null && item.fetchedAt !== null);
  if (answered.length < lists.length) found.add("answer_missing");
  if (answered.some((item) => (item.answer?.truncatedTransportTypes.length ?? 0) > 0)) {
    found.add("list_truncated");
  }
  const empty = answered.length > 0 && answered.every((item) => item.answer?.entries.length === 0);
  if (empty) found.add("source_empty");
  const reasons = BOARD_COVERAGE_REASONS.filter((reason) => found.has(reason));
  const state =
    answered.length === 0 || empty ? "none" : reasons.length > 0 ? "partial" : "complete";
  return { state, reasons, evas: [{ eva, state, reasons }] };
}

function realtimeOf(
  input: OpenBoardsBoardInput,
  lists: readonly OpenBoardsListInput[],
): Board["realtime"] {
  const fetched = lists.flatMap((item) =>
    item.answer && item.fetchedAt !== null ? [item.fetchedAt] : [],
  );
  const oldest = fetched.length === 0 ? null : Math.min(...fetched);
  const age = oldest === null ? null : Math.max(0, Math.floor((input.at - oldest) / 1000));
  const entries = lists.reduce<number | null>(
    (sum, item) => (item.answer ? (sum ?? 0) + item.answer.entries.length : sum),
    null,
  );
  return {
    state: age === null ? "none" : age <= FRESH_S ? "current" : "stale",
    knownAt: oldest === null ? null : utcIso(oldest),
    ageSeconds: age,
    freshSeconds: FRESH_S,
    maxAgeSeconds: MAX_AGE_S,
    answers: [
      {
        eva: input.eva,
        knownAt: oldest === null ? null : utcIso(oldest),
        held: heldOf(entries),
        stops: entries,
      },
    ],
  };
}

/**
 * The board of one station from one OpenBoards answer per list, with the rules of the IRIS board: a row is in the
 * window when its scheduled or predicted time is; a cancelled call has no predicted time, nor has a call whose time is
 * the timetable's (`timeType` SCHEDULE); calls the source marks without passenger change are counted, not listed;
 * a cancelled run of a train that runs under another journey at the same scheduled time is counted, not listed;
 * a call moved between two stop places of the station (cancelled at one, added at the other, one journey and
 * scheduled time) is one row (`movedCalls`); reasons are cause codes with the neutral class applied. Entries of
 * vehicles that are not trains, at stop places without an EVA number, or whose row would break the contract are left
 * out and counted per answer; a list whose answer is missing is empty and the coverage says so.
 */
export function assembleOpenBoardsBoard(input: OpenBoardsBoardInput): Board {
  const window = { from: input.from, to: input.from + input.minutes * 60_000 };
  const lists = [input.departures, input.arrivals];
  const own = ownEvas(input.eva);
  const departures = listOf(input.departures, window, own);
  const arrivals = listOf(input.arrivals, window, own);
  const fetched = lists.flatMap((item) =>
    item.answer && item.fetchedAt !== null ? [item.fetchedAt] : [],
  );
  const name =
    lists.map((item) => item.answer?.station ?? null).find((value) => value !== null) ??
    lists
      .map((item) => item.answer?.names.get(String(input.eva)) ?? null)
      .find((value) => value !== null) ??
    null;
  return {
    station: { eva: input.eva, name, evas: [input.eva] },
    at: utcIso(input.at),
    window: { from: utcIso(window.from), to: utcIso(window.to), minutes: input.minutes },
    departures: departures.rows,
    arrivals: arrivals.rows,
    realtime: realtimeOf(input, lists),
    planSlots: [],
    coverage: coverageOf(input.eva, lists),
    knownAt: fetched.length === 0 ? null : utcIso(Math.max(...fetched)),
    hiddenCalls: departures.hidden + arrivals.hidden,
    replacedCalls: departures.replaced + arrivals.replaced,
    movedCalls: departures.moved + arrivals.moved,
    source: OPENBOARDS_BOARD_SOURCE,
    sourceAnswers: [departures.answer, arrivals.answer],
  };
}
