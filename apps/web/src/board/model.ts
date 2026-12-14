import type { StationBoardRow } from "@gerlines/schema/station-board";
import { madeOnce } from "../made-once.ts";
import { type DelayClass, delayClassOf, wholeDelayMinutes } from "../modes/delay.ts";
import type { CategoryKey } from "../motion/categories.ts";

export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;

/** The filter chips of the board: what people ask for, not the seven map categories. */
export const BOARD_GROUPS = ["long", "regional", "sbahn", "other"] as const;
export type BoardGroup = (typeof BOARD_GROUPS)[number];

const GROUP_OF: Readonly<Record<string, BoardGroup>> = {
  hsr: "long",
  ld: "long",
  night: "long",
  rfast: "regional",
  reg: "regional",
  sbahn: "sbahn",
  urban: "sbahn",
};

const MARK_OF: Readonly<Record<string, CategoryKey>> = {
  hsr: "hsr",
  ld: "ld",
  night: "night",
  rfast: "rfast",
  reg: "reg",
  sbahn: "sbahn",
  urban: "sbahn",
};

export function groupOf(row: StationBoardRow): BoardGroup {
  return GROUP_OF[row.train.category] ?? "other";
}

/** The map's colour mark of the train, or null for a bus and the like, which the map does not draw. */
export function markOf(row: StationBoardRow): CategoryKey | null {
  return row.train.foreign ? "foreign" : (MARK_OF[row.train.category] ?? null);
}

export type BoardStatus =
  | { readonly kind: "cancelled" }
  /** Timetable only: no realtime value, which is not the same as on time. */
  | { readonly kind: "none" }
  | {
      readonly kind: "delay";
      readonly minutes: number;
      readonly level: Extract<DelayClass, "ok" | "minor" | "major" | "severe">;
    };

export function statusOf(row: StationBoardRow): BoardStatus {
  if (row.state === "cancelled") return { kind: "cancelled" };
  if (row.delaySeconds === null) return { kind: "none" };
  const level = delayClassOf({ delay: row.delaySeconds, realtime: true, foreign: false });
  return level === "none" || level === "foreign"
    ? { kind: "none" }
    : { kind: "delay", minutes: wholeDelayMinutes(row.delaySeconds), level };
}

const ms = (iso: string | null) => (iso === null ? null : Date.parse(iso));

export interface RowTimes {
  /** The time to be there for: expected where it is known, else planned. */
  readonly shown: number;
  /** The planned time, only where the shown one replaces it by a minute or more. */
  readonly replaced: number | null;
}

export function timesOf(row: StationBoardRow): RowTimes {
  const scheduled = ms(row.scheduledTime);
  const predicted = ms(row.predictedTime);
  const shown = predicted ?? scheduled ?? 0;
  const moved = row.delaySeconds !== null && wholeDelayMinutes(row.delaySeconds) !== 0;
  if (predicted === null || scheduled === null) return { shown, replaced: null };
  return moved ? { shown, replaced: scheduled } : { shown: scheduled, replaced: null };
}

export interface FaceTimes {
  /** The planned time: rows stand in its order, so the big figure reads sorted. */
  readonly planned: number;
  /** The expected time where it differs by a minute or more, shown beside the planned one in the delay's class tone. */
  readonly expected: number | null;
}

export function faceTimesOf(row: StationBoardRow): FaceTimes {
  const { shown, replaced } = timesOf(row);
  if (replaced === null) return { planned: shown, expected: null };
  return { planned: replaced, expected: row.state === "cancelled" ? null : shown };
}

export interface RowPlatform {
  readonly shown: string;
  readonly replaced: string | null;
}

export function platformOf(row: StationBoardRow): RowPlatform | null {
  const { scheduled, actual, changed } = row.platform;
  const shown = actual ?? scheduled;
  if (shown === null) return null;
  return { shown, replaced: changed === true && scheduled !== null ? scheduled : null };
}

/**
 * Whether the board gives platforms their own column: when at least half its rows know one. Below that a column of
 * dashes would squeeze the destinations, so a known platform stands in its row's line instead.
 */
export function platformColumnOf(rows: readonly StationBoardRow[]): boolean {
  const known = rows.filter((row) => platformOf(row) !== null).length;
  return known > 0 && known * 2 >= rows.length;
}

/** The track of a platform with its sections (`10 A-B` is track 10), which the platform filter lists. */
export function trackOf(platform: string): string {
  return /^\d+[a-z]?(?![\w])/i.exec(platform.trim())?.[0] ?? platform.trim();
}

const natural = madeOnce(() => new Intl.Collator("de", { numeric: true }));

export function tracksOf(rows: readonly StationBoardRow[]): string[] {
  const tracks = new Set(
    rows.flatMap((row) => {
      const platform = platformOf(row);
      return platform === null ? [] : [trackOf(platform.shown)];
    }),
  );
  return [...tracks].sort(natural().compare);
}

export interface BoardFilter {
  /** No group chosen shows every train. */
  readonly groups: readonly BoardGroup[];
  readonly track: string | null;
}

export const NO_FILTER: BoardFilter = { groups: [], track: null };

export function isFiltering(filter: BoardFilter): boolean {
  return filter.groups.length > 0 || filter.track !== null;
}

export function filterRows(
  rows: readonly StationBoardRow[],
  filter: BoardFilter,
): readonly StationBoardRow[] {
  if (!isFiltering(filter)) return rows;
  return rows.filter((row) => {
    if (filter.groups.length > 0 && !filter.groups.includes(groupOf(row))) return false;
    if (filter.track === null) return true;
    const platform = platformOf(row);
    return platform !== null && trackOf(platform.shown) === filter.track;
  });
}

/** The groups that have a train in the rows, in the order of the chips. */
export function groupsIn(rows: readonly StationBoardRow[]): BoardGroup[] {
  const present = new Set(rows.map(groupOf));
  return BOARD_GROUPS.filter((group) => present.has(group));
}

export interface BoardSummary {
  readonly trains: number;
  /** Trains with a realtime value: the share of late ones is of these, never of trains without one. */
  readonly known: number;
  readonly late: number;
  readonly cancelled: number;
}

export function summaryOf(rows: readonly StationBoardRow[]): BoardSummary {
  let known = 0;
  let late = 0;
  let cancelled = 0;
  for (const row of rows) {
    const status = statusOf(row);
    if (status.kind === "cancelled") cancelled += 1;
    if (status.kind !== "delay") continue;
    known += 1;
    if (status.level === "major" || status.level === "severe") late += 1;
  }
  return { trains: rows.length, known, late, cancelled };
}

export interface RibbonDot {
  readonly key: string;
  readonly minute: number;
  /** Its place in the stack of the minute, from the bottom. */
  readonly level: number;
  readonly status: BoardStatus;
  readonly group: BoardGroup;
}

/** Every train of the window as a dot over the minute it is expected at, stacked; trains outside are left out. */
export function ribbonOf(
  rows: readonly StationBoardRow[],
  fromMs: number,
  minutes: number,
): RibbonDot[] {
  const heights = new Map<number, number>();
  return rows.flatMap((row) => {
    const minute = Math.floor((timesOf(row).shown - fromMs) / MINUTE_MS);
    if (minute < 0 || minute >= minutes) return [];
    const level = heights.get(minute) ?? 0;
    heights.set(minute, level + 1);
    return [{ key: row.key, minute, level, status: statusOf(row), group: groupOf(row) }];
  });
}

/** Stops between here and the end, without the end itself and without stops the train no longer serves. */
export function viaOf(row: StationBoardRow): string[] {
  const end = row.end?.stopPlaceId ?? null;
  return row.via
    .filter(({ state, stopPlaceId }) => state !== "cancelled" && stopPlaceId !== end)
    .map(({ name }) => name);
}

const MAJOR = /\b(Hbf|Hauptbahnhof|Flughafen|Airport)\b/;

/**
 * At most `most` stops for a line that has no room for all: the first one, then the main stations and airports, then
 * the others in the order of the run. Always in running order, never a made-up one.
 */
export function viaHighlights(stops: readonly string[], most: number): string[] {
  if (stops.length <= most) return [...stops];
  const rank = (name: string, index: number) => (index === 0 ? 0 : MAJOR.test(name) ? 1 : 2);
  const chosen = stops
    .map((name, index) => ({ index, rank: rank(name, index) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, most)
    .map(({ index }) => index);
  return stops.filter((_, index) => chosen.includes(index));
}

/**
 * Stops in the town of the board's own station without the town's name, as the station's own boards write them:
 * Galluswarte, not Frankfurt (Main) Galluswarte. Only a main station names its town beyond doubt (Frankfurt (Main) of
 * Frankfurt (Main) Hbf), so the boards of other stations keep every name whole.
 */
export function withoutOwnTown(stops: readonly string[], station: string): string[] {
  const town = /^(.+) Hbf$/.exec(station)?.[1];
  if (town === undefined) return [...stops];
  const start = `${town} `;
  return stops.map((name) =>
    name.startsWith(start) && !name.startsWith(`${start}(`) ? name.slice(start.length) : name,
  );
}

export function endName(row: StationBoardRow): string | null {
  return row.end?.name ?? row.endName ?? null;
}
