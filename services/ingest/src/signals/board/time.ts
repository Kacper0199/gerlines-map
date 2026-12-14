import { berlinPlanSlot } from "../../db-apis/berlin-time.ts";

const HOUR_MS = 3_600_000;

const WALL = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Berlin",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

interface Wall {
  readonly date: string;
  readonly time: string;
}

function wallOf(epochMs: number): Wall {
  const p = Object.fromEntries(
    WALL.formatToParts(new Date(epochMs)).map((part) => [part.type, part.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}:${p.second}` };
}

/** An instant as ISO 8601 in UTC to the second (`2026-11-12T17:01:00Z`), as the train card writes it. */
export function utcIso(epochMs: number): string {
  return `${new Date(Math.floor(epochMs / 1000) * 1000).toISOString().slice(0, 19)}Z`;
}

/**
 * Whether an instant can lie in the repeated hour: clocks go back on the last Sunday of October at 01:00 UTC, so the
 * repeated wall hour spans 00:00 to 02:00 UTC of that Sunday (EU rule since 1996).
 */
function mayRepeat(epochMs: number): boolean {
  const date = new Date(epochMs);
  return (
    date.getUTCMonth() === 9 &&
    date.getUTCDay() === 0 &&
    date.getUTCDate() >= 25 &&
    date.getUTCHours() < 2
  );
}

/** The other instant with the same German wall-clock time (the repeated hour of the autumn switch), else null. */
export function otherInstant(epochMs: number): number | null {
  if (!mayRepeat(epochMs)) return null;
  const wall = wallOf(epochMs);
  for (const shifted of [epochMs - HOUR_MS, epochMs + HOUR_MS]) {
    const other = wallOf(shifted);
    if (other.date === wall.date && other.time === wall.time) return shifted;
  }
  return null;
}

export interface PlanSlot {
  /** German local date `YYYY-MM-DD` and hour, as the plan path names them. */
  readonly date: string;
  readonly hour: number;
  /** The path parts `YYMMDD` and `HH`. */
  readonly yymmdd: string;
  readonly hh: string;
}

/**
 * The plan answers (German local date and hour) whose hours meet `[fromMs, toMs)`, in time order. German offsets are
 * whole hours, so local hours begin on UTC hours: stepping through UTC hours never asks for the hour the spring
 * switch skips and asks once for the hour the autumn switch repeats.
 */
export function planSlots(fromMs: number, toMs: number): PlanSlot[] {
  const slots = new Map<string, PlanSlot>();
  for (let hour = Math.floor(fromMs / HOUR_MS) * HOUR_MS; hour < toMs; hour += HOUR_MS) {
    const { date, hour: hh } = berlinPlanSlot(hour);
    const key = `${date}/${hh}`;
    if (slots.has(key)) continue;
    slots.set(key, {
      date: `20${date.slice(0, 2)}-${date.slice(2, 4)}-${date.slice(4, 6)}`,
      hour: Number(hh),
      yymmdd: date,
      hh,
    });
  }
  return [...slots.values()];
}
