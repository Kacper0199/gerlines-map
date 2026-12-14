import { MINOR_FROM_MINUTES, wholeDelayMinutes } from "./delay.ts";
import { type PreferenceStorage, readPreference, writePreference } from "./preference.ts";

export const LABEL_MODES = ["off", "line", "delay"] as const;

export type LabelMode = (typeof LABEL_MODES)[number];

/** What a reader who never chose sees beside the trains: their line. */
export const DEFAULT_LABEL_MODE: LabelMode = "line";

export const LABEL_MIN_ZOOM = 10.5;

export const LABEL_MODE_KEY = "gerlines.labelMode";

export function isLabelMode(value: unknown): value is LabelMode {
  return LABEL_MODES.includes(value as LabelMode);
}

export function readLabelMode(storage?: PreferenceStorage): LabelMode {
  return readPreference(LABEL_MODE_KEY, isLabelMode, DEFAULT_LABEL_MODE, storage);
}

export function writeLabelMode(mode: LabelMode, storage?: PreferenceStorage): void {
  writePreference(LABEL_MODE_KEY, mode, storage);
}

export interface LabelSource {
  /**
   * The train's own product as its data names it (ICE, IC, EC, ECE, NJ, RJ, FLX), null or absent where the data does not say.
   * A line that is a bare number takes it; a category never stands in for it, since an EC runs in the same category as an IC.
   */
  readonly product?: string | null;
  readonly line: string | null;
  readonly trainNumber: number | null;
  readonly delay: number | null;
  readonly realtime: boolean;
  readonly foreign: boolean;
}

const BARE_NUMBER = /^\d+$/;

/** The text drawn beside a train: empty where the data is missing or the train is on time, never a made up value. */
export function labelOf(mode: LabelMode, trip: LabelSource): string {
  if (mode === "line") return lineLabel(trip);
  if (mode === "delay") return delayLabel(trip);
  return "";
}

function lineLabel(trip: LabelSource): string {
  const line = trip.line?.trim() || null;
  if (line === null) return trip.trainNumber === null ? "" : String(trip.trainNumber);
  const product = trip.product?.trim();
  return product && BARE_NUMBER.test(line) ? `${product} ${line}` : line;
}

function delayLabel(trip: LabelSource): string {
  if (trip.foreign || !trip.realtime || trip.delay === null) return "";
  const minutes = wholeDelayMinutes(trip.delay);
  return minutes < MINOR_FROM_MINUTES ? "" : `+${minutes}`;
}
