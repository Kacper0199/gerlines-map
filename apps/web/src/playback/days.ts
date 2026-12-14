import type { WindowList } from "../live/playback/window-index.ts";
import { madeOnce } from "../made-once.ts";

const ZONE = "Europe/Berlin";
const HOUR_S = 3600;
const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

const parts = madeOnce(
  () =>
    new Intl.DateTimeFormat("en-GB", {
      timeZone: ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
    }),
);

function berlin(seconds: number): { key: string; hour: number } {
  const fields: Record<string, string> = {};
  for (const part of parts().formatToParts(seconds * 1000)) {
    if (part.type !== "literal") fields[part.type] = part.value;
  }
  return { key: `${fields.year}-${fields.month}-${fields.day}`, hour: Number(fields.hour) };
}

/** A Berlin calendar day that has rendered hours: its bounds in Unix seconds and the starts of those hours. */
export interface RenderedDay {
  /** `YYYY-MM-DD` on the Berlin calendar. */
  readonly key: string;
  /** Midnight that starts the day and midnight that ends it; 23 or 25 hours apart when the clocks change. */
  readonly start: number;
  readonly end: number;
  /** The starts of the rendered hours, in order. */
  readonly hours: readonly number[];
}

export interface Span {
  readonly from: number;
  readonly to: number;
}

export interface DayTick {
  readonly at: number;
  /** The hour on the Berlin wall clock, 0 to 23. */
  readonly hour: number;
}

function midnightOf(key: string): number {
  const match = DAY_KEY.exec(key);
  if (!match) return Number.NaN;
  const utc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 1000;
  for (const offset of [1, 2, 0, 3]) {
    const candidate = utc - offset * HOUR_S;
    const found = berlin(candidate);
    if (found.key === key && found.hour === 0) return candidate;
  }
  return utc - HOUR_S;
}

function nextKey(key: string): string {
  const match = DAY_KEY.exec(key);
  if (!match) return key;
  const next = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + 1));
  return next.toISOString().slice(0, 10);
}

/**
 * The days a visitor can pick, newest first, from the rendered hours themselves: no clock of the device decides what
 * is listed, so a recorded day of any age shows as long as the server plays it.
 */
export function renderedDays(list: WindowList): RenderedDay[] {
  const days = new Map<string, number[]>();
  for (const window of list.windows) {
    const { key } = berlin(window.start);
    const hours = days.get(key) ?? [];
    hours.push(window.start);
    days.set(key, hours);
  }
  return [...days.entries()]
    .map(([key, hours]) => ({
      key,
      start: midnightOf(key),
      end: midnightOf(nextKey(key)),
      hours: [...hours].sort((a, b) => a - b),
    }))
    .sort((a, b) => b.start - a.start);
}

/** The stretches of the day that can be played: neighbouring rendered hours joined. */
export function spansOf(day: RenderedDay): Span[] {
  const spans: { from: number; to: number }[] = [];
  for (const start of day.hours) {
    const last = spans.at(-1);
    if (last && last.to === start) last.to = start + HOUR_S;
    else spans.push({ from: start, to: start + HOUR_S });
  }
  return spans;
}

export function dayOfInstant(
  days: readonly RenderedDay[],
  instant: number,
): RenderedDay | undefined {
  return days.find((day) => instant >= day.start && instant < day.end);
}

/**
 * The playable instant nearest to `instant` on the day: itself inside a rendered hour, else the nearest edge of one
 * (one second before an end, so the instant lies inside the hour). Null when the day has no rendered hour.
 */
export function snapToRendered(day: RenderedDay, instant: number): number | null {
  let best: number | null = null;
  let distance = Number.POSITIVE_INFINITY;
  for (const span of spansOf(day)) {
    const last = span.to - 1;
    const clamped = Math.min(Math.max(instant, span.from), last);
    const away = Math.abs(clamped - instant);
    if (away < distance) {
      best = clamped;
      distance = away;
    }
  }
  return best;
}

/**
 * The day a playback is shown on. A playback that has ended stands on the last instant of its hour, which at the end
 * of a day is the midnight that starts the next one: it is still shown on the day it played.
 */
export function playedDay(
  days: readonly RenderedDay[],
  playback: { readonly position: number; readonly phase: string },
): RenderedDay | undefined {
  return dayOfInstant(days, playback.phase === "ended" ? playback.position - 1 : playback.position);
}

/** One tick per whole hour of the day, with the hour the Berlin clock shows there. */
export function dayTicks(day: RenderedDay): DayTick[] {
  const ticks: DayTick[] = [];
  for (let at = day.start; at < day.end; at += HOUR_S) {
    ticks.push({ at, hour: berlin(at).hour });
  }
  return ticks;
}

/** Where an instant lies on the day's ruler, 0 at its first midnight and 1 at its last. */
export function dayFraction(day: RenderedDay, instant: number): number {
  const length = day.end - day.start;
  if (!(length > 0)) return 0;
  return Math.min(1, Math.max(0, (instant - day.start) / length));
}

export function instantAtFraction(day: RenderedDay, fraction: number): number {
  const clamped = Math.min(1, Math.max(0, fraction));
  return Math.min(day.end - 1, Math.round(day.start + clamped * (day.end - day.start)));
}
