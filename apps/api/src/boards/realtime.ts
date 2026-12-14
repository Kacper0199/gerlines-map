import { chooseSource, type SourceActivity } from "@gerlines/schema/source-priority";

/** One change of a source's prediction for one stop of a trip (`stop_event_forecast`), times in epoch ms. */
export interface PredictionChange {
  readonly sourceId: string;
  readonly stopIndex: number;
  readonly observedAt: number;
  readonly arrival: number | null;
  readonly departure: number | null;
  readonly arrivalDelayS: number | null;
  readonly departureDelayS: number | null;
  readonly cancelled: boolean;
  readonly explicit: boolean;
}

/** A source's folded state of the call (`stop_event`): the platforms, and the final times where no change log is held. */
export interface FoldedCall {
  readonly sourceId: string;
  readonly observedAt: number;
  readonly platformScheduled: string | null;
  readonly platformActual: string | null;
  readonly additional: boolean;
  readonly cancelled: boolean;
  readonly arrival: number | null;
  readonly departure: number | null;
  readonly arrivalDelayS: number | null;
  readonly departureDelayS: number | null;
}

export interface PlatformChange {
  readonly sourceId: string;
  readonly occurredAt: number;
  readonly actual: string | null;
}

/** When a source reported the trip at all (`trip_instance_source`), changed predictions or not. */
export interface SourceSpan {
  readonly sourceId: string;
  readonly last: number;
}

/** Everything recorded about one call, whatever the instant asked; `callAt` reads it as known at an instant. */
export interface CallHistory {
  readonly changes: readonly PredictionChange[];
  /** Changes of the trip's other stops that were cancelled at some time. */
  readonly otherStops: readonly PredictionChange[];
  readonly folded: readonly FoldedCall[];
  readonly platforms: readonly PlatformChange[];
  readonly spans: readonly SourceSpan[];
}

export interface CallState {
  readonly sourceId: string | null;
  readonly knownAt: number | null;
  readonly arrival: number | null;
  readonly departure: number | null;
  readonly arrivalDelayS: number | null;
  readonly departureDelayS: number | null;
  readonly explicit: boolean;
  readonly cancelled: boolean;
  readonly additional: boolean;
  readonly platformScheduled: string | null;
  readonly platformActual: string | null;
  /** Indexes of the trip's other stops the source has cancelled. */
  readonly cancelledStops: ReadonlySet<number>;
}

const NOTHING: CallState = {
  sourceId: null,
  knownAt: null,
  arrival: null,
  departure: null,
  arrivalDelayS: null,
  departureDelayS: null,
  explicit: false,
  cancelled: false,
  additional: false,
  platformScheduled: null,
  platformActual: null,
  cancelledStops: new Set(),
};

function newest<T extends { readonly observedAt: number }>(rows: readonly T[]): T | undefined {
  let found: T | undefined;
  for (const row of rows) if (!found || row.observedAt > found.observedAt) found = row;
  return found;
}

/** A folded state counts at `at` when the source had already said it, or when its times have passed by then. */
function knownFolded(row: FoldedCall, at: number): boolean {
  if (row.observedAt <= at) return true;
  const last = row.departure ?? row.arrival;
  return last !== null && last <= at;
}

function cancelledStopsAt(
  rows: readonly PredictionChange[],
  sourceId: string,
  at: number,
): Set<number> {
  const latest = new Map<number, PredictionChange>();
  for (const row of rows) {
    if (row.sourceId !== sourceId || row.observedAt > at) continue;
    const held = latest.get(row.stopIndex);
    if (!held || row.observedAt > held.observedAt) latest.set(row.stopIndex, row);
  }
  return new Set([...latest.values()].flatMap((row) => (row.cancelled ? [row.stopIndex] : [])));
}

function platformAt(
  history: CallHistory,
  folded: FoldedCall | undefined,
  at: number,
): string | null {
  if (!folded) return null;
  if (folded.observedAt <= at) return folded.platformActual;
  let found: PlatformChange | undefined;
  for (const row of history.platforms) {
    if (row.sourceId !== folded.sourceId || row.occurredAt > at) continue;
    if (!found || row.occurredAt > found.occurredAt) found = row;
  }
  return found?.actual ?? null;
}

function activityOf(
  rows: readonly { readonly sourceId: string; readonly observedAt: number }[],
  spans: readonly SourceSpan[],
  at: number,
): SourceActivity[] {
  return [...new Set(rows.map((row) => row.sourceId))].map((sourceId) => {
    const seen = rows.filter((row) => row.sourceId === sourceId).map((row) => row.observedAt);
    const first = Math.min(at, ...seen);
    const reported = spans.find((span) => span.sourceId === sourceId)?.last ?? Math.max(...seen);
    const last = Math.max(first, Math.min(at, reported));
    return { sourceId, firstSeen: Math.floor(first / 1000), lastSeen: Math.floor(last / 1000) };
  });
}

/**
 * The call as known at `at` (epoch ms), from one source: the one the live engine's rule picks among those that had
 * reported this call by then (`chooseSource`, without the stickiness a running engine keeps). Nothing observed after
 * `at` is used, except the folded time of a call that had already happened on a day whose change log is not held.
 */
export function callAt(history: CallHistory, category: string | null, at: number): CallState {
  const reported = history.changes.filter((row) => row.observedAt <= at);
  const logged = new Set(history.changes.map((row) => row.sourceId));
  const folded = history.folded.filter((row) => !logged.has(row.sourceId) && knownFolded(row, at));
  const activity = activityOf([...reported, ...folded], history.spans, at);
  const sourceId = chooseSource(category, null, activity, Math.floor(at / 1000))?.sourceId;
  if (sourceId === undefined) return NOTHING;
  const change = newest(reported.filter((row) => row.sourceId === sourceId));
  const fold = history.folded.find((row) => row.sourceId === sourceId);
  const state = change ?? fold;
  if (!state) return NOTHING;
  return {
    sourceId,
    knownAt: Math.min(at, state.observedAt),
    arrival: state.arrival,
    departure: state.departure,
    arrivalDelayS: state.arrivalDelayS,
    departureDelayS: state.departureDelayS,
    explicit: change?.explicit ?? true,
    cancelled: state.cancelled,
    additional: fold?.additional ?? false,
    platformScheduled: fold?.platformScheduled ?? null,
    platformActual: platformAt(history, fold, at),
    cancelledStops: cancelledStopsAt(history.otherStops, sourceId, at),
  };
}
