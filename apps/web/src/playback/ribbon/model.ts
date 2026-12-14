import type { DayRibbon, RibbonMark, RibbonQuarter } from "@gerlines/schema/day-ribbon";
import { dayFraction, type RenderedDay, snapToRendered, spansOf } from "../days.ts";

export const SMALL_STEP_SECONDS = 60;
export const BIG_STEP_SECONDS = 300;
export const PAGE_STEP_SECONDS = 3600;

export interface ShownQuarter {
  /** Unix seconds of the quarter hour the figures stand for. */
  readonly at: number;
  readonly quarter: RibbonQuarter | null;
}

const startOf = (ribbon: DayRibbon) => Date.parse(ribbon.start) / 1000;

/** The quarter hour an instant lies in. */
export function quarterAt(ribbon: DayRibbon, instant: number): ShownQuarter | null {
  const start = startOf(ribbon);
  const index = Math.floor((instant - start) / ribbon.stepSeconds);
  const quarter = ribbon.quarters[index];
  return quarter === undefined ? null : { at: start + index * ribbon.stepSeconds, quarter };
}

/** The newest quarter hour with figures. */
export function newestQuarter(ribbon: DayRibbon): ShownQuarter | null {
  const index = ribbon.quarters.findLastIndex((quarter) => quarter !== null);
  return index < 0 ? null : quarterAt(ribbon, startOf(ribbon) + index * ribbon.stepSeconds);
}

export function lateShare(quarter: RibbonQuarter | null): number | null {
  return quarter === null || quarter.measured === 0 ? null : quarter.late / quarter.measured;
}

export interface Peaks {
  readonly running: number;
  readonly share: number;
}

export function peaksOf(ribbon: DayRibbon): Peaks {
  return {
    running: Math.max(0, ...ribbon.quarters.map((quarter) => quarter?.running ?? 0)),
    share: Math.max(0, ...ribbon.quarters.map((quarter) => lateShare(quarter) ?? 0)),
  };
}

export interface MarkGroup {
  /** Where the group stands on the ruler, 0 to 1. */
  readonly fraction: number;
  readonly marks: readonly RibbonMark[];
}

/** Marks whose targets would overlap on a ruler of `width` pixels, joined; each group stands at its middle. */
export function groupMarks(
  marks: readonly RibbonMark[],
  day: RenderedDay,
  width: number,
  target = 24,
): MarkGroup[] {
  const placed = marks
    .map((mark) => ({ mark, at: dayFraction(day, Date.parse(mark.at) / 1000) }))
    .sort((a, b) => a.at - b.at);
  const groups: { first: number; last: number; marks: RibbonMark[] }[] = [];
  const middle = (group: { first: number; last: number }) => (group.first + group.last) / 2;
  for (const { mark, at } of placed) {
    const last = groups.at(-1);
    if (last && (at - middle(last)) * width < target) {
      last.marks.push(mark);
      last.last = at;
    } else groups.push({ first: at, last: at, marks: [mark] });
  }
  for (let index = 1; index < groups.length; index += 1) {
    const before = groups[index - 1];
    const group = groups[index];
    if (!(before && group) || (middle(group) - middle(before)) * width >= target) continue;
    groups.splice(index - 1, 2, {
      first: before.first,
      last: group.last,
      marks: [...before.marks, ...group.marks],
    });
    index = Math.max(0, index - 2);
  }
  return groups.map((group) => ({ fraction: middle(group), marks: group.marks }));
}

/** The playable instant `by` seconds away; a step that would stay at the edge of a gap goes over it. */
export function stepOver(day: RenderedDay, position: number, by: number): number | null {
  const target = snapToRendered(day, position + by);
  if (target === null) return null;
  if (by > 0 ? target > position : target < position) return target;
  const spans = spansOf(day);
  if (by > 0) return spans.find((span) => span.from > position)?.from ?? null;
  const before = spans.findLast((span) => span.to <= position);
  return before ? before.to - 1 : null;
}

export type PlaybackKey =
  | { readonly do: "toggle" }
  | { readonly do: "start" }
  | { readonly do: "end" }
  | { readonly do: "step"; readonly by: number };

/**
 * What a key does on the time dock: space and K play and pause, arrows a minute (five with Shift), J and L five,
 * Home the start and End the last playable second.
 */
export function playbackKey(key: string, shift = false): PlaybackKey | null {
  const arrow = shift ? BIG_STEP_SECONDS : SMALL_STEP_SECONDS;
  switch (key.length === 1 ? key.toLowerCase() : key) {
    case " ":
    case "k":
      return { do: "toggle" };
    case "j":
      return { do: "step", by: -BIG_STEP_SECONDS };
    case "l":
      return { do: "step", by: BIG_STEP_SECONDS };
    case "ArrowLeft":
      return { do: "step", by: -arrow };
    case "ArrowRight":
      return { do: "step", by: arrow };
    case "Home":
      return { do: "start" };
    case "End":
      return { do: "end" };
    default:
      return null;
  }
}

const RULER_STEPS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-SMALL_STEP_SECONDS, -BIG_STEP_SECONDS],
  ArrowDown: [-SMALL_STEP_SECONDS, -BIG_STEP_SECONDS],
  ArrowRight: [SMALL_STEP_SECONDS, BIG_STEP_SECONDS],
  ArrowUp: [SMALL_STEP_SECONDS, BIG_STEP_SECONDS],
  PageDown: [-PAGE_STEP_SECONDS, -PAGE_STEP_SECONDS],
  PageUp: [PAGE_STEP_SECONDS, PAGE_STEP_SECONDS],
};

/** The first and the last playable second of the day. */
export function playableEnds(
  day: RenderedDay,
): { readonly first: number; readonly last: number } | null {
  const spans = spansOf(day);
  const first = spans[0];
  const last = spans.at(-1);
  return first && last ? { first: first.from, last: last.to - 1 } : null;
}

/**
 * Where a key moves the focused ruler from `from`: arrows a minute and five with Shift, Page Up and Page Down an hour,
 * each over the gaps; Home and End the first and the last playable second. At an end it stays; other keys give null.
 */
export function rulerKeyTarget(
  day: RenderedDay,
  from: number,
  key: string,
  shift: boolean,
): number | null {
  const ends = playableEnds(day);
  if (ends === null) return null;
  if (key === "Home") return ends.first;
  if (key === "End") return ends.last;
  const steps = RULER_STEPS[key];
  if (steps === undefined) return null;
  return stepOver(day, from, shift ? steps[1] : steps[0]) ?? from;
}

export interface CalendarCell {
  readonly key: string;
  readonly dayOfMonth: number;
  readonly day: RenderedDay | null;
}

export interface CalendarMonth {
  /** `YYYY-MM`. */
  readonly key: string;
  /** Weeks from Monday; null outside the month. */
  readonly weeks: readonly (readonly (CalendarCell | null)[])[];
}

/** The months that hold rendered days, oldest first. */
export function calendarMonths(days: readonly RenderedDay[]): CalendarMonth[] {
  const byKey = new Map(days.map((day) => [day.key, day]));
  const months = [...new Set(days.map((day) => day.key.slice(0, 7)))].sort();
  return months.map((key) => {
    const [year = 0, month = 1] = key.split("-").map(Number);
    const length = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const lead = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
    const cells: (CalendarCell | null)[] = new Array(lead).fill(null);
    for (let dayOfMonth = 1; dayOfMonth <= length; dayOfMonth += 1) {
      const cell = `${key}-${String(dayOfMonth).padStart(2, "0")}`;
      cells.push({ key: cell, dayOfMonth, day: byKey.get(cell) ?? null });
    }
    while (cells.length % 7 !== 0) cells.push(null);
    return {
      key,
      weeks: Array.from({ length: cells.length / 7 }, (_, week) =>
        cells.slice(week * 7, week * 7 + 7),
      ),
    };
  });
}

/** The hours of the day that can be played and the hours it has. */
export function completeness(day: RenderedDay): { readonly ready: number; readonly of: number } {
  return { ready: day.hours.length, of: (day.end - day.start) / 3600 };
}
