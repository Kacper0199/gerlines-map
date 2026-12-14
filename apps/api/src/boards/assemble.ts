import { normalizePlatform, sameTrack } from "@gerlines/schema/platform";
import type {
  BoardDirection,
  BoardTimeKind,
  StationBoardCall,
  StationBoardRow,
} from "@gerlines/schema/station-board";
import { type CallHistory, type CallState, callAt } from "./realtime.ts";
import type { PatternStop, PlannedCall } from "./timetable.ts";

/** One call of a station with everything recorded about it. */
export interface HeldCall {
  readonly plan: PlannedCall;
  readonly history: CallHistory;
}

/** A call as known at the board's instant, with the times of the asked direction. */
export interface BoardCallState {
  readonly plan: PlannedCall;
  readonly state: CallState;
  readonly scheduled: number;
  readonly predicted: number | null;
  readonly delayS: number | null;
}

const iso = (ms: number) => new Date(ms).toISOString();

/** The call in the asked direction at `at`, or null when the train does not depart (arrive) here for passengers. */
export function boardCallAt(
  held: HeldCall,
  direction: BoardDirection,
  at: number,
): BoardCallState | null {
  const { plan } = held;
  const departures = direction === "departures";
  const scheduled = departures ? plan.departure : plan.arrival;
  if (scheduled === null || !(departures ? plan.boarding : plan.alighting)) return null;
  if (plan.added && plan.added.knownAt > at) return null;
  const state = callAt(held.history, plan.train.category, at);
  if (state.cancelled) return { plan, state, scheduled, predicted: null, delayS: null };
  const predicted = departures
    ? (state.departure ?? state.arrival)
    : (state.arrival ?? state.departure);
  const delayS = departures ? state.departureDelayS : state.arrivalDelayS;
  return {
    plan,
    state,
    scheduled,
    predicted,
    delayS: predicted === null ? null : (delayS ?? Math.round((predicted - scheduled) / 1000)),
  };
}

/** Scheduled or predicted inside `[from, to)`. */
export function inWindow(call: BoardCallState, from: number, to: number): boolean {
  const within = (time: number | null) => time !== null && time >= from && time < to;
  return within(call.scheduled) || within(call.predicted);
}

/** Board order, also the order of the cursor: scheduled time, then the row's key. */
export function rowKey(call: BoardCallState): string {
  return `${call.plan.tripInstanceId}:${call.plan.stopIndex}`;
}

export function compareCalls(a: BoardCallState, b: BoardCallState): number {
  if (a.scheduled !== b.scheduled) return a.scheduled - b.scheduled;
  const left = rowKey(a);
  const right = rowKey(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

function timeKind(call: BoardCallState, at: number): BoardTimeKind {
  if (call.predicted === null) return "none";
  if (call.predicted <= at) return "happened";
  return call.state.explicit ? "predicted" : "propagated";
}

interface Path {
  readonly via: StationBoardCall[];
  readonly end: PatternStop | null;
  readonly plannedEnd: PatternStop | null;
}

/** The stops beyond the call (before it for arrivals) and the end the train still serves. */
function pathOf(
  call: BoardCallState,
  stops: readonly PatternStop[],
  direction: BoardDirection,
): Path {
  const beyond = stops.filter((stop) =>
    direction === "departures"
      ? stop.stopIndex > call.plan.stopIndex
      : stop.stopIndex < call.plan.stopIndex,
  );
  const gone = call.state.cancelledStops;
  const planned = (direction === "departures" ? beyond.at(-1) : beyond[0]) ?? null;
  const served = beyond.filter((stop) => !gone.has(stop.stopIndex));
  const actual = (direction === "departures" ? served.at(-1) : served[0]) ?? null;
  const end = call.state.cancelled ? planned : (actual ?? planned);
  return {
    via: beyond.map((stop) => ({
      stopPlaceId: stop.stopPlaceId,
      name: stop.name,
      state: gone.has(stop.stopIndex) ? "cancelled" : "scheduled",
    })),
    end,
    plannedEnd: planned !== null && planned !== end ? planned : null,
  };
}

export function platformOf(call: BoardCallState): StationBoardRow["platform"] {
  const { state, plan } = call;
  const scheduled = normalizePlatform(state.platformScheduled ?? plan.platform, plan.dhid);
  const actual = normalizePlatform(state.platformActual, plan.dhid);
  return {
    scheduled,
    actual,
    changed: scheduled === null || actual === null ? null : !sameTrack(scheduled, actual),
  };
}

const placeOf = (stop: PatternStop | null) =>
  stop === null ? null : { stopPlaceId: stop.stopPlaceId, name: stop.name };

export interface RowContext {
  readonly at: number;
  readonly direction: BoardDirection;
  readonly stops: readonly PatternStop[];
  readonly lineId: string | null;
  readonly causes: readonly string[];
}

export function boardRow(call: BoardCallState, context: RowContext): StationBoardRow {
  const { plan, state } = call;
  const path = pathOf(call, context.stops, context.direction);
  const platform = platformOf(call);
  const others = context.stops.filter((stop) => stop.stopIndex !== plan.stopIndex);
  const wholeRun = others.every((stop) => state.cancelledStops.has(stop.stopIndex));
  const changed =
    platform.changed === true ||
    path.plannedEnd !== null ||
    path.via.some((stop) => stop.state !== "scheduled");
  return {
    key: rowKey(call),
    train: {
      tripInstanceId: plan.tripInstanceId,
      serviceDate: plan.serviceDate,
      ...plan.train,
      lineId: context.lineId,
    },
    stopIndex: plan.stopIndex,
    stopPlaceId: plan.stopPlaceId,
    scheduledTime: iso(call.scheduled),
    predictedTime: call.predicted === null ? null : iso(call.predicted),
    timeKind: timeKind(call, context.at),
    delaySeconds: call.delayS,
    platform,
    state: state.cancelled
      ? "cancelled"
      : state.additional || plan.added
        ? "added"
        : changed
          ? "changed"
          : "scheduled",
    cancelledScope: state.cancelled ? (wholeRun ? "run" : "stop") : null,
    end: placeOf(path.end),
    plannedEnd: placeOf(path.plannedEnd),
    via: path.via,
    causes: [...context.causes],
    sourceId: state.sourceId,
    knownAt: state.knownAt === null ? null : iso(state.knownAt),
  };
}
