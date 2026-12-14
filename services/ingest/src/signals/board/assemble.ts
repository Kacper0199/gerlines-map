import type { Board, BoardCall, BoardRow, BoardTrain } from "@gerlines/schema";
import { BOARD_SOURCE } from "@gerlines/schema";
import { sameTrack } from "@gerlines/schema/platform";
import type {
  IrisEvent,
  IrisEventStatus,
  IrisMessage,
  IrisStop,
  IrisTripLabel,
} from "../../db-apis/iris.ts";
import { parseIrisStopId } from "../../realtime/iris.ts";
import { CAUSE_CODES, causeCode, isNeutral, lookupCause, NEUTRAL_CAUSE } from "../causes.ts";
import { coverageOf, heldOf } from "./coverage.ts";
import { foldMoved } from "./moved.ts";
import { otherInstant, type PlanSlot, utcIso } from "./time.ts";

/** A change answer at most this old is current: the recorder asks every station every three minutes. */
export const FRESH_S = 600;
/** A change answer older than this is not applied: its expected times are no longer expectations. */
export const MAX_AGE_S = 7_200;
/** Plan answers read before the window, so a train planned earlier and expected inside it keeps its plan. */
export const PLAN_LOOKBACK_MS = 2 * 3_600_000;

/** One recorded DB Timetables answer, parsed. */
export interface BoardAnswer {
  /** The EVA the answer was asked for. */
  readonly eva: number;
  readonly endpoint: "plan" | "fchg";
  /** When it was fetched (epoch ms); an unchanged fetch of the same content counts as its fetch. */
  readonly observedAt: number;
  readonly station: string | null;
  readonly stops: readonly IrisStop[];
}

export interface SlotStatus {
  readonly slot: PlanSlot;
  readonly eva: number;
  /** An hour of the window, not one read before it. */
  readonly inWindow: boolean;
  readonly knownAt: number | null;
  /** Stops of the answer read; null when none was recorded. */
  readonly stops: number | null;
}

export interface BoardInput {
  readonly eva: number;
  /** The EVAs whose answers were read: the station's own and its platform areas. */
  readonly evas: readonly number[];
  /** The instant the board is as known at (epoch ms). */
  readonly at: number;
  /** Window start (epoch ms) and length. */
  readonly from: number;
  readonly minutes: number;
  /** Plan answers fetched at or before `at`, at most the newest per slot and EVA. */
  readonly plans: readonly BoardAnswer[];
  /** Change answers: per EVA the newest fetched at or before `at` and at most `MAX_AGE_S` old. */
  readonly changes: readonly BoardAnswer[];
  readonly slots: readonly SlotStatus[];
  /** Per EVA read, the first answer ever recorded for it (epoch ms), null when none is. */
  readonly recordedSince: readonly { readonly eva: number; readonly at: number | null }[];
}

type Side = "arrival" | "departure";

interface PlannedSide {
  time: string | null;
  platform: string | null;
  path: readonly string[] | null;
  status: IrisEventStatus | null;
  line: string | null;
  hidden: boolean;
  display: string | null;
}

interface StopState {
  readonly id: string;
  readonly eva: number;
  label: IrisTripLabel | null;
  arrival: PlannedSide | null;
  departure: PlannedSide | null;
  inPlan: boolean;
  knownAt: number;
  changed: {
    arrival: IrisEvent | null;
    departure: IrisEvent | null;
    messages: IrisMessage[];
  } | null;
}

const ms = (iso: string | null): number | null => (iso === null ? null : Date.parse(iso));

function mergeSide(older: PlannedSide | null, event: IrisEvent | null): PlannedSide | null {
  if (!event) return older;
  return {
    time: event.plannedTime ?? older?.time ?? null,
    platform: event.plannedPlatform ?? older?.platform ?? null,
    path: event.plannedPath ?? older?.path ?? null,
    status: event.plannedStatus ?? older?.status ?? null,
    line: event.line ?? older?.line ?? null,
    hidden: event.hidden || (older?.hidden ?? false),
    display: event.displayName ?? older?.display ?? null,
  };
}

/** Folds the planned side of every answer (plans, then changes, each oldest first: the newest named value wins). */
function foldStops(input: BoardInput): Map<string, StopState> {
  const stops = new Map<string, StopState>();
  const ordered = [
    ...[...input.plans].sort((a, b) => a.observedAt - b.observedAt),
    ...[...input.changes].sort((a, b) => a.observedAt - b.observedAt),
  ];
  for (const answer of ordered) {
    for (const stop of answer.stops) {
      if (!parseIrisStopId(stop.id)) continue;
      const known = stops.get(stop.id);
      const state: StopState = known ?? {
        id: stop.id,
        eva: stop.eva ?? answer.eva,
        label: null,
        arrival: null,
        departure: null,
        inPlan: false,
        knownAt: answer.observedAt,
        changed: null,
      };
      state.label = stop.tripLabel ?? state.label;
      state.arrival = mergeSide(state.arrival, stop.arrival);
      state.departure = mergeSide(state.departure, stop.departure);
      state.inPlan ||= answer.endpoint === "plan";
      state.knownAt = Math.max(state.knownAt, answer.observedAt);
      if (answer.endpoint === "fchg") {
        state.changed = {
          arrival: stop.arrival,
          departure: stop.departure,
          messages: [
            ...stop.messages,
            ...(stop.arrival?.messages ?? []),
            ...(stop.departure?.messages ?? []),
          ],
        };
      }
      stops.set(stop.id, state);
    }
  }
  return stops;
}

const DISPLAY = /^([A-Za-z]{1,5}) (\d{1,6})$/;

function trainOf(stop: StopState, planned: PlannedSide | null): BoardTrain {
  const label = stop.label;
  const display = DISPLAY.exec(
    planned?.display ?? stop.departure?.display ?? stop.arrival?.display ?? "",
  );
  const line = planned?.line ?? stop.departure?.line ?? stop.arrival?.line ?? null;
  return {
    category: label?.category ?? display?.[1] ?? null,
    number: label?.number ?? display?.[2] ?? null,
    line,
    filter: label?.filter && /^[A-Z]$/.test(label.filter) ? label.filter : null,
  };
}

/** `common(i, j)`: the length of the longest common run of `a` from `i` and `b` from `j`. */
function commonRuns(a: readonly string[], b: readonly string[]): (i: number, j: number) => number {
  const width = b.length + 1;
  const table = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[i] === b[j]
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  return (i, j) => table[i * width + j] ?? 0;
}

/** The calls in running order: planned and kept, added by the changes, cancelled by them (a longest common run). */
export function callsOf(
  planned: readonly string[] | null,
  current: readonly string[] | null,
): BoardCall[] {
  if (current === null) return (planned ?? []).map((name) => ({ name, state: "scheduled" }));
  if (planned === null) return current.map((name) => ({ name, state: null }));
  const common = commonRuns(planned, current);
  const calls: BoardCall[] = [];
  let i = 0;
  let j = 0;
  while (i < planned.length || j < current.length) {
    const here = planned[i];
    const there = current[j];
    if (here !== undefined && here === there) {
      calls.push({ name: here, state: "scheduled" });
      i += 1;
      j += 1;
    } else if (
      there !== undefined &&
      (here === undefined || common(i, j + 1) >= common(i + 1, j))
    ) {
      calls.push({ name: there, state: "added" });
      j += 1;
    } else {
      calls.push({ name: here as string, state: "cancelled" });
      i += 1;
    }
  }
  return calls;
}

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

const CAUSE_ORDER = new Map(CAUSE_CODES.map((cause, index) => [cause.code, index]));

/** Orders cause codes as the taxonomy lists them. */
export const byCauseOrder = (a: string, b: string): number =>
  (CAUSE_ORDER.get(a) ?? 0) - (CAUSE_ORDER.get(b) ?? 0);

/** The cause of a message as the notice parser maps it: delay codes and HIM categories, unknown when unmapped. */
function causeOf(message: IrisMessage): string | null {
  if (message.type === "h") {
    if (message.category === null) return null;
    const found = lookupCause("iris_him_category", message.category);
    return found.mapped ? found.causeCode : "unknown";
  }
  if (message.code === null) return null;
  const found = lookupCause("iris_code", message.code);
  if (found.mapped) return found.causeCode;
  return message.type === "d" ? "unknown" : null;
}

/** A message without validity holds; one with a validity holds when the row's time lies inside it. */
function holdsAt(message: IrisMessage, at: number | null): boolean {
  if (at === null) return true;
  const from = ms(message.validFrom);
  const to = ms(message.validTo);
  return (from === null || from <= at) && (to === null || at <= to);
}

/**
 * Reasons and notes of a stop from its current messages (deleted ones and those not valid at the row's time left
 * out): cause codes only, so a message whose cause involves persons gives the neutral code and nothing else; quality
 * causes are notes.
 */
function reasonsOf(
  messages: readonly IrisMessage[],
  at: number | null,
): { reasons: string[]; notes: string[] } {
  const reasons = new Set<string>();
  const notes = new Set<string>();
  for (const message of messages) {
    if (message.deleted || !holdsAt(message, at)) continue;
    const cause = causeOf(message);
    if (cause === null) continue;
    if (isNeutral(cause)) reasons.add(NEUTRAL_CAUSE);
    else if (causeCode(cause)?.family === "quality") notes.add(cause);
    else reasons.add(cause);
  }
  return { reasons: [...reasons].sort(byCauseOrder), notes: [...notes].sort(byCauseOrder) };
}

interface SideView {
  readonly planned: PlannedSide | null;
  readonly changed: IrisEvent | null;
  readonly status: IrisEventStatus;
  readonly currentPath: readonly string[] | null;
}

function viewOf(stop: StopState, side: Side): SideView | null {
  const planned = stop[side];
  const changed = stop.changed?.[side] ?? null;
  if (!planned && !changed) return null;
  return {
    planned,
    changed,
    status: changed?.changedStatus ?? planned?.status ?? "planned",
    currentPath: changed?.changedPath ?? planned?.path ?? null,
  };
}

/**
 * `run` when every call of the stop is cancelled and no current path holds a station; `stop` when a call stays or a
 * current path still holds one; null when the answers hold no path to tell.
 */
function cancelledScope(views: readonly SideView[]): "stop" | "run" | null {
  if (views.some((view) => view.status !== "cancelled")) return "stop";
  if (views.some((view) => (view.currentPath?.length ?? 0) > 0)) return "stop";
  if (views.every((view) => view.currentPath !== null)) return "run";
  return null;
}

/** A changed platform is a change when its track differs from the planned one (`sameTrack`); a sector is not. */
function platformOf(view: SideView): BoardRow["platform"] {
  const planned = view.planned?.platform ?? null;
  const changed = view.changed?.changedPlatform ?? null;
  return {
    scheduled: planned,
    actual: changed ?? planned,
    changed: changed === null ? false : planned === null ? null : !sameTrack(changed, planned),
  };
}

/**
 * The planned instant and whether a wall time of the row lies in the repeated autumn hour. There the planned local
 * time names two instants: with a changed time, the one nearer to it is taken; without, the parser's (nearest to the
 * fetch of the answer, in practice the first).
 */
function plannedInstant(view: SideView): { planned: number | null; repeated: boolean } {
  const planned = ms(view.planned?.time ?? null);
  const expected = ms(view.changed?.changedTime ?? null);
  const other = planned === null ? null : otherInstant(planned);
  const repeated = other !== null || (expected !== null && otherInstant(expected) !== null);
  if (planned === null || other === null || expected === null) return { planned, repeated };
  return {
    planned: Math.abs(other - expected) < Math.abs(planned - expected) ? other : planned,
    repeated,
  };
}

function endOf(calls: readonly BoardCall[], planned: readonly string[] | null, side: Side) {
  const served = calls.filter((call) => call.state !== "cancelled").map((call) => call.name);
  const pick = (names: readonly string[]) =>
    (side === "departure" ? names[names.length - 1] : names[0]) ?? null;
  return pick(served) ?? pick(planned ?? []);
}

function stateOf(view: SideView, platformChanged: boolean | null): BoardRow["state"] {
  if (view.status === "cancelled") return "cancelled";
  if (view.status === "added") return "added";
  const plannedPath = view.planned?.path ?? null;
  const changedPath = view.changed?.changedPath ?? null;
  const pathChanged =
    plannedPath !== null && changedPath !== null && !sameList(plannedPath, changedPath);
  return platformChanged === true || pathChanged ? "changed" : "scheduled";
}

const isoOrNull = (at: number | null): string | null => (at === null ? null : utcIso(at));

interface Window {
  readonly from: number;
  readonly to: number;
}

const inside = (at: number | null, window: Window): boolean =>
  at !== null && at >= window.from && at < window.to;

function rowOf(
  stop: StopState,
  side: Side,
  views: readonly SideView[],
  window: Window,
): BoardRow | null {
  const view = viewOf(stop, side);
  if (!view) return null;
  const cancelled = view.status === "cancelled";
  const { planned, repeated } = plannedInstant(view);
  const expected = cancelled ? null : ms(view.changed?.changedTime ?? null);
  if (!inside(planned, window) && !inside(expected, window)) return null;
  const platform = platformOf(view);
  const plannedPath = view.planned?.path ?? null;
  const calls = callsOf(plannedPath, view.changed?.changedPath ?? null);
  const { reasons, notes } = reasonsOf(stop.changed?.messages ?? [], expected ?? planned);
  const cancelledAt = cancelled ? ms(view.changed?.cancellationTime ?? null) : null;
  return {
    stopId: stop.id,
    eva: stop.eva,
    train: trainOf(stop, view.planned),
    scheduledTime: isoOrNull(planned),
    predictedTime: isoOrNull(expected),
    delaySeconds:
      planned === null || expected === null ? null : Math.round((expected - planned) / 1000),
    platform,
    state: stateOf(view, platform.changed),
    cancelledScope: cancelled ? cancelledScope(views) : null,
    cancelledAt: isoOrNull(cancelledAt),
    destinationOrOrigin: endOf(calls, plannedPath, side),
    calls,
    reasons,
    notes,
    planMissing: !stop.inPlan,
    repeatedHour: repeated,
    knownAt: utcIso(stop.knownAt),
  };
}

export const rowTime = (row: BoardRow): number =>
  Date.parse(row.scheduledTime ?? row.predictedTime ?? "") || Number.POSITIVE_INFINITY;

function realtimeOf(input: BoardInput): Board["realtime"] {
  const oldest = input.changes.reduce<number | null>(
    (found, answer) => (found === null ? answer.observedAt : Math.min(found, answer.observedAt)),
    null,
  );
  const age = oldest === null ? null : Math.max(0, Math.floor((input.at - oldest) / 1000));
  return {
    state: age === null ? "none" : age <= FRESH_S ? "current" : "stale",
    knownAt: oldest === null ? null : utcIso(oldest),
    ageSeconds: age,
    freshSeconds: FRESH_S,
    maxAgeSeconds: MAX_AGE_S,
    answers: input.evas.map((eva) => {
      const answer = input.changes.find((item) => item.eva === eva);
      const stops = answer ? answer.stops.length : null;
      return {
        eva,
        knownAt: answer ? utcIso(answer.observedAt) : null,
        held: heldOf(stops),
        stops,
      };
    }),
  };
}

function stationName(input: BoardInput): string | null {
  const answers = [...input.changes, ...input.plans].sort((a, b) => b.observedAt - a.observedAt);
  return (
    answers.find((answer) => answer.eva === input.eva && answer.station)?.station ??
    answers.find((answer) => answer.station)?.station ??
    null
  );
}

const trainKey = (row: BoardRow): string | null =>
  row.train.number === null || row.scheduledTime === null
    ? null
    : `${row.train.category}|${row.train.number}|${row.scheduledTime}`;

/**
 * Rows of a list without the cancelled trip versions of trains that run under another IRIS trip: when a whole run is
 * cancelled and the same train (category, number, planned time) has a row that is not cancelled, IRIS replaced the
 * trip (EUR 9471 on 2026-11-12: trip start 17:53 cancelled, 17:52 running), and the train appears once.
 */
export function withoutReplaced(rows: readonly BoardRow[]): { rows: BoardRow[]; replaced: number } {
  const running = new Set(
    rows.filter((row) => row.state !== "cancelled").map((row) => trainKey(row)),
  );
  running.delete(null);
  const kept = rows.filter((row) => {
    const key = trainKey(row);
    return !(row.cancelledScope === "run" && key !== null && running.has(key));
  });
  return { rows: kept, replaced: rows.length - kept.length };
}

/**
 * The board of one station as known at `at`: every arrival and departure whose planned or expected time lies in the
 * window, from the plan answers and the newest change answer of each EVA, both fetched at or before `at`. Rules:
 * - the planned side (time, platform, path, line, status, train label) takes the newest value any answer names, the
 *   changes' repeats included; the changed side comes from the newest change answer only, which holds every current
 *   change of the station, so a change taken back is gone;
 * - a call is cancelled or added by its changed status, else by its planned status; a cancelled call has no expected
 *   time; the expected time is the feed's changed time, and a delay exists only beside a planned time;
 * - a stop seen only in the changes is listed with what they give (`planMissing`), never with a guessed plan;
 * - calls the feed marks hidden are counted, not listed; one stop is one row per list, a through train in both; a
 *   cancelled trip version of a train that runs under another trip is counted, not listed; a call moved between
 *   two station numbers of the station (a cancelled stop and an added stop of one trip and scheduled time) is one row.
 */
export function assembleBoard(input: BoardInput): Board {
  const to = input.from + input.minutes * 60_000;
  const lists: Record<Side, BoardRow[]> = { arrival: [], departure: [] };
  let hiddenCalls = 0;
  for (const stop of foldStops(input).values()) {
    const views = (["arrival", "departure"] as const).flatMap((side) => viewOf(stop, side) ?? []);
    for (const side of ["arrival", "departure"] as const) {
      const row = rowOf(stop, side, views, { from: input.from, to });
      if (!row) continue;
      if (stop[side]?.hidden) hiddenCalls += 1;
      else lists[side].push(row);
    }
  }
  const movedDepartures = foldMoved(lists.departure);
  const movedArrivals = foldMoved(lists.arrival);
  const departures = withoutReplaced(movedDepartures.rows);
  const arrivals = withoutReplaced(movedArrivals.rows);
  const order = (a: BoardRow, b: BoardRow) =>
    rowTime(a) - rowTime(b) || a.stopId.localeCompare(b.stopId);
  const answers = [...input.plans, ...input.changes];
  const newest = answers.reduce<number | null>(
    (found, answer) => Math.max(found ?? answer.observedAt, answer.observedAt),
    null,
  );
  return {
    station: { eva: input.eva, name: stationName(input), evas: [...input.evas] },
    at: utcIso(input.at),
    window: { from: utcIso(input.from), to: utcIso(to), minutes: input.minutes },
    departures: departures.rows.sort(order),
    arrivals: arrivals.rows.sort(order),
    realtime: realtimeOf(input),
    planSlots: input.slots.map(({ slot, eva, inWindow, knownAt, stops }) => ({
      date: slot.date,
      hour: slot.hour,
      eva,
      inWindow,
      knownAt: knownAt === null ? null : utcIso(knownAt),
      held: heldOf(stops),
      stops,
    })),
    coverage: coverageOf(input, FRESH_S),
    knownAt: newest === null ? null : utcIso(newest),
    hiddenCalls,
    replacedCalls: departures.replaced + arrivals.replaced,
    movedCalls: movedDepartures.moved + movedArrivals.moved,
    source: BOARD_SOURCE,
  };
}
