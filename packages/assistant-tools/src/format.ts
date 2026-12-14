import { wholeDelayMinutesOrNull } from "@gerlines/schema/minutes";

/** The time zone every time in a tool result is written in, with its offset. */
export const RESULT_TIME_ZONE = "Europe/Berlin";

const BERLIN = new Intl.DateTimeFormat("en-GB", {
  timeZone: RESULT_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZoneName: "longOffset",
});

/**
 * An instant as ISO 8601 in Berlin local time with its offset, to the second
 * (`2026-10-25T17:03:00+01:00`); the zone changes with daylight saving time like the clocks do.
 */
export function berlinTime(instant: string | number): string {
  const ms = typeof instant === "number" ? instant : Date.parse(instant);
  if (!Number.isFinite(ms)) throw new RangeError("not an instant");
  const part: Record<string, string> = {};
  for (const { type, value } of BERLIN.formatToParts(ms)) part[type] = value;
  const zone = part.timeZoneName ?? "GMT";
  const offset = zone === "GMT" ? "+00:00" : zone.slice(3);
  return `${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}:${part.second}${offset}`;
}

export function berlinTimeOrNull(instant: string | null | undefined): string | null {
  return instant === null || instant === undefined ? null : berlinTime(instant);
}

/** Whole minutes of a delay as the map's train card shows it: truncated toward zero (D-092). */
export function wholeMinutes(seconds: number | null | undefined): number | null {
  return wholeDelayMinutesOrNull(seconds);
}

/** Minutes to one decimal, for averages and quantiles of the statistics. */
export function tenthMinutes(seconds: number): number;
export function tenthMinutes(seconds: number | null | undefined): number | null;
export function tenthMinutes(seconds: number | null | undefined): number | null {
  if (seconds === null || seconds === undefined) return null;
  return roundTenth(seconds / 60);
}

/** A share from 0 to 1 as a percentage to one decimal. */
export function percent(share: number): number;
export function percent(share: number | null | undefined): number | null;
export function percent(share: number | null | undefined): number | null {
  if (share === null || share === undefined) return null;
  return roundTenth(share * 100);
}

/** A measure to one decimal, or null. */
export function tenthOrNull(value: number | null | undefined): number | null {
  return value === null || value === undefined ? null : roundTenth(value);
}

function roundTenth(value: number): number {
  const rounded = Math.round(Math.abs(value) * 10) / 10;
  return value < 0 && rounded > 0 ? -rounded : rounded;
}

/** The first `limit` items and how many there were, so a capped list always states its total. */
export function capped<T>(items: readonly T[], limit: number): { items: T[]; total: number } {
  return { items: items.slice(0, limit), total: items.length };
}
