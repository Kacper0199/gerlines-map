import type { Journey, JourneyLeg } from "@gerlines/schema/journeys";
import { berlinLocalOf } from "./berlin-time.ts";

const HOUR_MS = 3_600_000;
const HALF_HOUR_MS = HOUR_MS / 2;
const TICKS_MAX = 7;
const TICK_STEPS_H = [1, 2, 3, 4, 6, 12, 24];
/** Under this share of the axis the longest journey would draw as a sliver, so bars compare lengths instead. */
const CLOCK_SHARE_MIN = 0.22;

export interface BarSegment {
  readonly leg: JourneyLeg;
  /** Shares of the bar's width, 0 to 1. */
  readonly start: number;
  readonly width: number;
}

export interface BarTick {
  readonly ms: number;
  readonly at: number;
}

/**
 * How the leg bars of a list share one scale: `clock`, where a bar stands at its time of day under the hours, or
 * `length`, where every bar starts at the left and only its length counts, once the list spans many times one journey.
 */
export interface BarScale {
  readonly kind: "clock" | "length";
  readonly startMs: number;
  readonly spanMs: number;
  readonly ticks: readonly BarTick[];
}

function clockTicks(startMs: number, spanMs: number): BarTick[] {
  const step = TICK_STEPS_H.find((hours) => spanMs / HOUR_MS / hours <= TICKS_MAX) ?? 24;
  const ticks: BarTick[] = [];
  for (let ms = Math.ceil(startMs / HOUR_MS) * HOUR_MS; ms <= startMs + spanMs; ms += HOUR_MS) {
    const hour = Number(berlinLocalOf(ms).slice(11, 13));
    if (hour % step === 0) ticks.push({ ms, at: (ms - startMs) / spanMs });
  }
  return ticks;
}

export function barScale(journeys: readonly Pick<Journey, "departure" | "arrival">[]): BarScale {
  if (journeys.length === 0) return { kind: "length", startMs: 0, spanMs: HOUR_MS, ticks: [] };
  const starts = journeys.map((journey) => Date.parse(journey.departure));
  const ends = journeys.map((journey) => Date.parse(journey.arrival));
  const startMs = Math.floor(Math.min(...starts) / HALF_HOUR_MS) * HALF_HOUR_MS;
  const endMs = Math.ceil(Math.max(...ends) / HALF_HOUR_MS) * HALF_HOUR_MS;
  const spanMs = Math.max(endMs - startMs, HALF_HOUR_MS);
  const longest = Math.max(...ends.map((end, index) => end - (starts[index] ?? end)), 60_000);
  return longest / spanMs < CLOCK_SHARE_MIN
    ? { kind: "length", startMs: 0, spanMs: longest, ticks: [] }
    : { kind: "clock", startMs, spanMs, ticks: clockTicks(startMs, spanMs) };
}

/** Where each leg of a journey stands on the scale; a delay moves a leg as it moves its times. */
export function barSegments(
  journey: Pick<Journey, "departure" | "legs">,
  scale: BarScale,
): BarSegment[] {
  const origin = scale.kind === "clock" ? scale.startMs : Date.parse(journey.departure);
  return journey.legs.map((leg) => ({
    leg,
    start: (Date.parse(leg.departure) - origin) / scale.spanMs,
    width: (Date.parse(leg.arrival) - Date.parse(leg.departure)) / scale.spanMs,
  }));
}
