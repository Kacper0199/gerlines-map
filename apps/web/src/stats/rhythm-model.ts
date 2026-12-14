import type { StatsRhythmCell } from "@gerlines/schema/stats";
import { addDays } from "./periods.ts";

/** A weekday hour with fewer observed arrivals has no share worth a colour. */
export const MIN_CELL_ARRIVALS = 10;

export interface WeekCell {
  readonly weekday: number;
  readonly hour: number;
  readonly observed: number;
  readonly days: number;
  /** Null under `MIN_CELL_ARRIVALS`. */
  readonly share: number | null;
}

export interface RiverHour {
  readonly hour: number;
  readonly observed: number;
  readonly under6: number;
  readonly late6: number;
  readonly late16: number;
  readonly cancelled: number;
}

/** Monday 0 to Sunday 6. */
export function weekdayOf(day: string): number {
  return (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
}

/** The 168 hours of a week, Monday 00 first, each summed over the days of the period. */
export function weekCells(cells: readonly StatsRhythmCell[]): WeekCell[] {
  const sums = Array.from({ length: 168 }, () => ({ observed: 0, under6: 0, days: 0 }));
  for (const cell of cells) {
    const sum = sums[weekdayOf(cell.day) * 24 + cell.hour];
    if (sum === undefined || cell.observedArrivals === 0) continue;
    sum.observed += cell.observedArrivals;
    sum.under6 += cell.under6;
    sum.days += 1;
  }
  return sums.map((sum, index) => ({
    weekday: Math.floor(index / 24),
    hour: index % 24,
    observed: sum.observed,
    days: sum.days,
    share: sum.observed >= MIN_CELL_ARRIVALS ? sum.under6 / sum.observed : null,
  }));
}

export function riverHours(cells: readonly StatsRhythmCell[]): RiverHour[] {
  return Array.from({ length: 24 }, (_, hour) => {
    const own = cells.filter((cell) => cell.hour === hour);
    const sum = (pick: (cell: StatsRhythmCell) => number) =>
      own.reduce((total, cell) => total + pick(cell), 0);
    const observed = sum((cell) => cell.observedArrivals);
    const under6 = sum((cell) => cell.under6);
    const under16 = sum((cell) => cell.under16);
    return {
      hour,
      observed,
      under6,
      late6: under16 - under6,
      late16: observed - under16,
      cancelled: sum((cell) => cell.cancelled),
    };
  });
}

/** The hour with the lowest share on time among those with enough arrivals. */
export function worstHour(hours: readonly RiverHour[]): RiverHour | null {
  const judged = hours.filter((entry) => entry.observed >= MIN_CELL_ARRIVALS);
  return judged.reduce<RiverHour | null>(
    (worst, entry) =>
      worst === null || entry.under6 / entry.observed < worst.under6 / worst.observed
        ? entry
        : worst,
    null,
  );
}

export interface YearDay {
  readonly day: string;
  readonly share: number;
  readonly arrivals: number;
  /** `own` is the statistics database, `finals` the collected finals of DB stations. */
  readonly source: "own" | "finals";
}

export const YEAR_WEEKS = 53;

/** The 371 days of 53 weeks that end with the week of `last`, Monday first. */
export function yearDays(last: string): string[] {
  const start = addDays(last, -weekdayOf(last) - (YEAR_WEEKS - 1) * 7);
  return Array.from({ length: YEAR_WEEKS * 7 }, (_, index) => addDays(start, index));
}

/** Under this part of the middle day's arrivals a recorded day is a fragment, whose share says nothing of the day. */
const WHOLE_DAY_SHARE = 0.5;

/** One record per day: our own recording where it holds a whole day, else the collected finals. */
export function yearValues(
  own: readonly { day: string; punctual6: number | null; observedArrivals: number }[],
  finals: readonly { day: string; share: number; arrivals: number }[],
): Map<string, YearDay> {
  const values = new Map<string, YearDay>();
  for (const { day, share, arrivals } of finals) {
    values.set(day, { day, share, arrivals, source: "finals" });
  }
  const counts = [
    ...finals.map(({ arrivals }) => arrivals),
    ...own.flatMap(({ observedArrivals }) => (observedArrivals > 0 ? [observedArrivals] : [])),
  ].sort((a, b) => a - b);
  const least = (counts[Math.floor(counts.length / 2)] ?? 0) * WHOLE_DAY_SHARE;
  for (const { day, punctual6, observedArrivals } of own) {
    if (punctual6 !== null && observedArrivals >= least) {
      values.set(day, { day, share: punctual6, arrivals: observedArrivals, source: "own" });
    }
  }
  return values;
}
