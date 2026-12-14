import type { NetworkOutlook } from "@gerlines/schema/outlooks";

export type NetworkEntity = NetworkOutlook["entities"][number];
export type NetworkDay = NetworkEntity["history"][number];
export type Horizon = NetworkEntity["horizons"][number];

/** The observed days the chart draws before the fan: eight weeks, so each weekday appears eight times. */
export const CHART_DAYS = 56;

/** The places of the quantiles in an answer (5, 10, 25, 50, 75, 90, 95 %). */
export const Q = { p10: 1, p25: 2, p50: 3, p75: 4, p90: 5 } as const;

export function isMiss(day: NetworkDay): boolean {
  return day.dayAhead !== null && (day.share < day.dayAhead.low || day.share > day.dayAhead.high);
}

/** How many of the days that had a forecast ended inside its 8 in 10 range. */
export function rangeHits(history: readonly NetworkDay[]): { hits: number; days: number } {
  const judged = history.filter((day) => day.dayAhead !== null);
  return { hits: judged.filter((day) => !isMiss(day)).length, days: judged.length };
}

/** The four weeks of the protocol that were read once, after every choice (docs/forecasting.md, section 15). */
export const UNTOUCHED_WEEKS = { from: "2026-09-28", to: "2026-10-25" } as const;

/** The hits on the untouched weeks, once the history holds all of them; null before that. */
export function untouchedHits(
  history: readonly NetworkDay[],
): { hits: number; days: number } | null {
  const { from, to } = UNTOUCHED_WEEKS;
  if (!history.some((day) => day.day >= to)) return null;
  const found = rangeHits(history.filter((day) => day.day >= from && day.day <= to));
  return found.days === 0 ? null : found;
}

/**
 * The forecast to speak of: the one for the shown day, which a fresh origin reaches one day ahead, else the one for
 * the day after it, else the nearest that may be shown.
 */
export function headlineForecast(entity: NetworkEntity): Horizon | null {
  const forecast = entity.today ?? entity.tomorrow ?? entity.horizons[0] ?? null;
  return forecast?.quantiles === null ? null : forecast;
}

/** The forecasts drawn after the last observed day, nearest first, only those with numbers. */
export function fanHorizons(entity: NetworkEntity): (Horizon & { quantiles: number[] })[] {
  return entity.horizons.filter(
    (horizon): horizon is Horizon & { quantiles: number[] } => horizon.quantiles !== null,
  );
}

const STEP = 0.05;

/**
 * The share axis: the values shown with their ranges, opened to the next 5 points on both sides and to an even number
 * of steps, so the middle tick is a whole number too.
 */
export function shareDomain(values: readonly number[]): { low: number; high: number } {
  let low = Math.max(0, Math.floor(Math.min(...values) / STEP + 1e-9));
  let high = Math.min(1 / STEP, Math.ceil(Math.max(...values) / STEP - 1e-9));
  if (high === low) high += 1;
  if ((high - low) % 2 === 1) {
    if (low > 0) low -= 1;
    else high += 1;
  }
  return { low: low * STEP, high: high * STEP };
}

const FAN_SHARE = 0.2;

/**
 * Where a mark stands across the plot, from 0 to 1: the observed days share the left part, the forecasts take the last
 * fifth, so one or two days ahead open as a fan one can read. Without a forecast the days take it all.
 */
export function placeAcross(index: number, observed: number, forecasts: number): number {
  const left = forecasts === 0 ? 1 : 1 - FAN_SHARE;
  if (index < observed) return ((index + 0.5) / observed) * left;
  return left + ((index - observed + 1) / forecasts) * FAN_SHARE;
}

export interface Span {
  readonly from: number;
  readonly days: readonly NetworkDay[];
}

/** The runs of neighbouring days that had a forecast; a day without one breaks the band. */
export function forecastSpans(history: readonly NetworkDay[]): Span[] {
  const spans: { from: number; days: NetworkDay[] }[] = [];
  history.forEach((day, index) => {
    if (day.dayAhead === null) return;
    const last = spans.at(-1);
    if (last !== undefined && last.from + last.days.length === index) last.days.push(day);
    else spans.push({ from: index, days: [day] });
  });
  return spans;
}
