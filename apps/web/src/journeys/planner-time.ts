const CLOCK = /^(\d{1,2})(?:[:. ](\d{1,2}))?$/;
const COMPACT = /^(\d{1,2})(\d{2})$/;

const pad = (value: number) => String(value).padStart(2, "0");

/** A typed time of day as `HH:mm`: 17:45, 1745, 17.45, 905 and 9 are all read; anything else is null. */
export function parseClock(text: string): string | null {
  const trimmed = text.trim();
  const match = COMPACT.exec(trimmed) ?? CLOCK.exec(trimmed);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = match[2] === undefined ? 0 : Number(match[2]);
  if (hour > 23 || minute > 59) return null;
  return `${pad(hour)}:${pad(minute)}`;
}

/** The `HH:mm` of a Berlin local `YYYY-MM-DDTHH:mm`. */
export function clockOf(local: string): string {
  return local.slice(11, 16);
}

/** The `YYYY-MM-DD` of a Berlin local `YYYY-MM-DDTHH:mm`. */
export function dayOf(local: string): string {
  return local.slice(0, 10);
}

export function withClock(local: string, clock: string): string {
  return `${dayOf(local)}T${clock}`;
}

export function withDay(local: string, day: string): string {
  return `${day}T${clockOf(local)}`;
}

/** The `YYYY-MM` of a `YYYY-MM-DD`. */
export function monthOf(day: string): string {
  return day.slice(0, 7);
}

/** The day `days` after a `YYYY-MM-DD`, or before it when negative. */
export function shiftDay(day: string, days: number): string {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  const at = new Date(Date.UTC(year, month - 1, date + days, 12));
  return `${at.getUTCFullYear()}-${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())}`;
}

/** The month `months` after a `YYYY-MM`, or before it when negative. */
export function shiftMonth(month: string, months: number): string {
  const [year, index] = month.split("-").map(Number) as [number, number];
  const at = new Date(Date.UTC(year, index - 1 + months, 1));
  return `${at.getUTCFullYear()}-${pad(at.getUTCMonth() + 1)}`;
}

/** A month in weeks from Monday to Sunday: each day as `YYYY-MM-DD`, null before the first and after the last. */
export function monthGrid(month: string): (string | null)[][] {
  const [year, index] = month.split("-").map(Number) as [number, number];
  const lead = (new Date(Date.UTC(year, index - 1, 1)).getUTCDay() + 6) % 7;
  const length = new Date(Date.UTC(year, index, 0)).getUTCDate();
  const cells: (string | null)[] = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length }, (_, day) => `${month}-${pad(day + 1)}`),
  ];
  while (cells.length % 7 !== 0) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, week) => cells.slice(week * 7, week * 7 + 7));
}

/** A day kept inside `first` to `last`, all `YYYY-MM-DD`. */
export function clampDay(day: string, first: string, last: string): string {
  if (day < first) return first;
  return day > last ? last : day;
}

const weekdayOf = (day: string) => (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7;

/** The same date in another month, or its last day when the month is shorter. */
function sameDateIn(day: string, months: number): string {
  const month = shiftMonth(day.slice(0, 7), months);
  const [year, index] = month.split("-").map(Number) as [number, number];
  const length = new Date(Date.UTC(year, index, 0)).getUTCDate();
  return `${month}-${pad(Math.min(Number(day.slice(8)), length))}`;
}

/**
 * Where a key moves the focus in a calendar from `day`: the arrows by a day or a week, Home and End to Monday and
 * Sunday of its week, Page Up and Page Down by a month. Null for any other key.
 */
export function calendarKey(key: string, day: string): string | null {
  switch (key) {
    case "ArrowLeft":
      return shiftDay(day, -1);
    case "ArrowRight":
      return shiftDay(day, 1);
    case "ArrowUp":
      return shiftDay(day, -7);
    case "ArrowDown":
      return shiftDay(day, 7);
    case "Home":
      return shiftDay(day, -weekdayOf(day));
    case "End":
      return shiftDay(day, 6 - weekdayOf(day));
    case "PageUp":
      return sameDateIn(day, -1);
    case "PageDown":
      return sameDateIn(day, 1);
    default:
      return null;
  }
}
