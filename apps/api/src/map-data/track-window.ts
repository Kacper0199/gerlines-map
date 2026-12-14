import type { TrackWindow } from "@gerlines/schema/map-data";

const BERLIN = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Berlin",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const DAY_MS = 86_400_000;

function berlinClock(at: Date): { date: string; time: string } {
  const parts = Object.fromEntries(
    BERLIN.formatToParts(at).map(({ type, value }) => [type, value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}

function startsOn(window: TrackWindow, date: string): boolean {
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
  return window.fromDate <= date && date <= window.toDate && window.weekdays.includes(weekday);
}

/**
 * Whether one of the windows is open at `at`, in German local time. A window whose end is not after its start runs into
 * the next day and belongs to the day it starts on. Without windows the period alone counts.
 */
export function windowOpen(windows: readonly TrackWindow[], at: Date): boolean {
  if (windows.length === 0) return true;
  const { date, time } = berlinClock(at);
  const before = new Date(Date.parse(`${date}T12:00:00Z`) - DAY_MS).toISOString().slice(0, 10);
  return windows.some((window) => {
    const overnight = window.toTime <= window.fromTime;
    if (startsOn(window, date) && time >= window.fromTime && (overnight || time <= window.toTime)) {
      return true;
    }
    return overnight && startsOn(window, before) && time < window.toTime;
  });
}
