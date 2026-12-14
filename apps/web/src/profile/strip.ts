import { type LegMeasure, legMeasure, type ProfileLeg, type Quantile } from "./model.ts";
import { CURTAIN_CAP_MINUTES, type GainClass } from "./scale.ts";

/** The strip never scales to less than this many minutes, so a line of small values does not look dramatic. */
export const STRIP_MIN_SCALE_MINUTES = 2;
/** The share a full bar stands for: half when no leg passes it, else every run. */
const SHARE_CEILINGS = [0.5, 1] as const;

export type StripBar =
  | {
      readonly leg: number;
      readonly status: "known";
      readonly basis: "train" | "all";
      /** Mean minutes added on the leg (negative: time made up). */
      readonly minutes: number;
      /** Bar length above and below the baseline as a share of the half height. */
      readonly up: number;
      readonly down: number;
      readonly gain: GainClass;
    }
  | { readonly leg: number; readonly status: "missing" };

export interface ProfileStripModel {
  readonly measure: Quantile;
  readonly bars: readonly StripBar[];
  /** The minutes the full half height stands for in the minutes measure. */
  readonly scaleMinutes: number;
  /** The share the full half height stands for in the shares measure. */
  readonly shareCeiling: number;
  /** Legs shown with all trains because this train has too few runs there, and its most runs on them. */
  readonly fallback: { readonly legs: number; readonly trainRuns: number } | null;
  /** The leg where this train loses the most on average, when that is a whole minute or more. */
  readonly worst: { readonly leg: number; readonly minutes: number } | null;
  /** The leg where it makes up the most, when that is a whole minute or more. */
  readonly best: { readonly leg: number; readonly minutes: number } | null;
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

type KnownBar = Extract<StripBar, { status: "known" }>;
type Extreme = { readonly leg: number; readonly minutes: number } | null;

/** The legs where this train itself loses and makes up the most on average, from a whole minute; all-train legs never count. */
function extremesOf(bars: readonly StripBar[]): { worst: Extreme; best: Extreme } {
  let worst: Extreme = null;
  let best: Extreme = null;
  for (const bar of bars) {
    if (bar.status !== "known" || bar.basis !== "train") continue;
    if (bar.minutes >= 1 && (worst === null || bar.minutes > worst.minutes)) {
      worst = { leg: bar.leg, minutes: bar.minutes };
    }
    if (bar.minutes <= -1 && (best === null || bar.minutes < best.minutes)) {
      best = { leg: bar.leg, minutes: bar.minutes };
    }
  }
  return { worst, best };
}

function fallbackOf(measures: readonly LegMeasure[]): ProfileStripModel["fallback"] {
  const shown = measures.filter(
    (value): value is Extract<LegMeasure, { status: "known" }> =>
      value.status === "known" && value.basis === "all",
  );
  if (shown.length === 0) return null;
  return { legs: shown.length, trainRuns: Math.max(...shown.map((value) => value.trainRuns)) };
}

/** Every bar with figures shows all trains: this train has runs enough on no section. */
export function allTrainsOnly(strip: ProfileStripModel): boolean {
  const known = strip.bars.filter((bar) => bar.status === "known");
  return known.length > 0 && known.every((bar) => bar.basis === "all");
}

/**
 * The profile as one bar per leg along the line, by the measure: the mean change up for time lost and down for time
 * made up, or the share losing a minute up and the share making one up down. Legs without figures stay gaps.
 */
export function profileStrip(legs: readonly ProfileLeg[], measure: Quantile): ProfileStripModel {
  const measured = legs.map((leg) => ({ leg, value: legMeasure(leg) }));
  const known = measured.flatMap(({ value }) => (value.status === "known" ? [value] : []));
  const largest = known.reduce((most, value) => Math.max(most, Math.abs(value.trainS / 60)), 0);
  const scaleMinutes = clamp(Math.ceil(largest), STRIP_MIN_SCALE_MINUTES, CURTAIN_CAP_MINUTES);
  const largestShare = known.reduce(
    (most, value) => Math.max(most, value.losing, value.gaining),
    0,
  );
  const shareCeiling = SHARE_CEILINGS.find((ceiling) => largestShare <= ceiling) ?? 1;
  const bars = measured.map(({ leg, value }): StripBar => {
    if (value.status !== "known") return { leg: leg.index, status: "missing" };
    const minutes = value.trainS / 60;
    const signed = clamp(minutes / scaleMinutes, -1, 1);
    const shares = measure === "shares";
    const bar: KnownBar = {
      leg: leg.index,
      status: "known",
      basis: value.basis,
      minutes,
      up: shares ? clamp(value.losing / shareCeiling, 0, 1) : Math.max(0, signed),
      down: shares ? clamp(value.gaining / shareCeiling, 0, 1) : Math.max(0, -signed),
      gain: value.gain,
    };
    return bar;
  });
  return {
    measure,
    bars,
    scaleMinutes,
    shareCeiling,
    fallback: fallbackOf(measured.map(({ value }) => value)),
    ...extremesOf(bars),
  };
}
