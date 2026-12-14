import { type StopRow, type TrainCardModel, timeOf } from "../model.ts";
import type { ForecastRow } from "./forecast-model.ts";

const MINUTE_MS = 60_000;

export interface FeedExpectation {
  readonly ms: number;
  readonly scheduledMs: number | null;
  readonly delayMinutes: number | null;
}

interface NextStopBase {
  readonly stop: string;
  /** What the live data predicts for the stop, null when it has no prediction for it. */
  readonly feed: FeedExpectation | null;
}

export type NextStopForecast =
  | (NextStopBase & {
      readonly kind: "range";
      readonly typicalMs: number;
      readonly typicalMinutes: number;
      readonly boundMs: number;
      readonly boundMinutes: number;
      readonly row: ForecastRow;
    })
  | (NextStopBase & { readonly kind: "none" });

function nextStop(model: TrainCardModel): StopRow | null {
  if (model.cancelled || !model.realtime) return null;
  return model.stops.find((stop) => stop.role === "next" && !stop.cancelled) ?? null;
}

function feedOf(stop: StopRow): FeedExpectation | null {
  const { predictedMs, scheduledMs } = stop.main;
  if (predictedMs === null) return null;
  return { ms: predictedMs, scheduledMs, delayMinutes: stop.delayMinutes };
}

/**
 * What the card can say about the arrival at the next stop: the live data's prediction and, where the history
 * forecast covers the stop, the typical arrival and the time 8 in 10 runs arrive by, both as the scheduled time plus
 * the forecast's whole minutes. `none` when the forecast leaves the stop out (it is served only at the horizons where
 * it passed its backtest) or the stop has no scheduled time. Null for a train that is cancelled, has arrived or runs
 * without realtime data: there is nothing to forecast from.
 */
export function nextStopForecast(model: TrainCardModel): NextStopForecast | null {
  const stop = nextStop(model);
  if (stop === null) return null;
  const base = { stop: stop.name, feed: feedOf(stop) };
  const row = model.forecast?.rows.find((candidate) => candidate.index === stop.index);
  const scheduledMs = stop.arrival.scheduledMs ?? timeOf(stop.arrival) ?? stop.main.scheduledMs;
  if (!row || scheduledMs === null) return { ...base, kind: "none" };
  return {
    ...base,
    kind: "range",
    typicalMs: scheduledMs + row.expectedMinutes * MINUTE_MS,
    typicalMinutes: row.expectedMinutes,
    boundMs: scheduledMs + row.upperMinutes * MINUTE_MS,
    boundMinutes: row.upperMinutes,
    row,
  };
}
