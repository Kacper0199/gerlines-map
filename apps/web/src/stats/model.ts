import { LOCALE_TAGS, type Locale } from "@gerlines/i18n";
import type { StatsDelayBin, StatsHour, StatsNetwork, StatsSummary } from "@gerlines/schema/stats";
import {
  MAJOR_FROM_MINUTES,
  MINOR_FROM_MINUTES,
  SEVERE_FROM_MINUTES,
  wholeDelayMinutes,
} from "../modes/delay.ts";
import { numberFormat } from "./format.ts";
import type { StatsData } from "./stats-client.ts";

export type DelayClass = "ok" | "minor" | "major" | "severe";

export interface DelayClassTotals {
  readonly ok: number;
  readonly minor: number;
  readonly major: number;
  readonly severe: number;
  readonly total: number;
}

export const DELAY_CLASSES: readonly DelayClass[] = ["ok", "minor", "major", "severe"];

const MINOR_FROM_S = MINOR_FROM_MINUTES * 60;
const MAJOR_FROM_S = MAJOR_FROM_MINUTES * 60;
const SEVERE_FROM_S = SEVERE_FROM_MINUTES * 60;

/** The classes of the Delay colour mode (DESIGN.md): early counts as on time. */
export function delayClassOf(lowerBoundS: number): DelayClass {
  if (lowerBoundS < MINOR_FROM_S) return "ok";
  if (lowerBoundS < MAJOR_FROM_S) return "minor";
  if (lowerBoundS < SEVERE_FROM_S) return "major";
  return "severe";
}

export function binClass(bin: StatsDelayBin): DelayClass {
  return delayClassOf(bin.fromS ?? Number.NEGATIVE_INFINITY);
}

export function delayClasses(histogram: readonly StatsDelayBin[]): DelayClassTotals {
  const sums = { ok: 0, minor: 0, major: 0, severe: 0 };
  for (const bin of histogram) sums[binClass(bin)] += bin.count;
  return { ...sums, total: sums.ok + sums.minor + sums.major + sums.severe };
}

export type DelayBandKey = "early" | "b0" | "b3" | "b6" | "b15" | "b30" | "b60";

export interface DelayBand {
  readonly key: DelayBandKey;
  /** First whole minute of the band, null for early. */
  readonly fromMin: number | null;
  /** Last whole minute of the band, null for the open end. */
  readonly toMin: number | null;
  readonly count: number;
  readonly share: number;
  readonly className: DelayClass;
  readonly minutes: readonly StatsDelayBin[];
}

const BAND_EDGES: readonly {
  readonly key: DelayBandKey;
  readonly fromMin: number | null;
  readonly toMin: number | null;
}[] = [
  { key: "early", fromMin: null, toMin: 0 },
  { key: "b0", fromMin: 0, toMin: MINOR_FROM_MINUTES - 1 },
  { key: "b3", fromMin: MINOR_FROM_MINUTES, toMin: MAJOR_FROM_MINUTES - 1 },
  { key: "b6", fromMin: MAJOR_FROM_MINUTES, toMin: SEVERE_FROM_MINUTES - 1 },
  { key: "b15", fromMin: SEVERE_FROM_MINUTES, toMin: 29 },
  { key: "b30", fromMin: 30, toMin: 59 },
  { key: "b60", fromMin: 60, toMin: null },
];

function bandIndexOf(bin: StatsDelayBin): number {
  if (bin.fromS === null || bin.fromS < 0) return 0;
  const minute = wholeDelayMinutes(bin.fromS);
  let index = 1;
  BAND_EDGES.forEach((edge, at) => {
    if (at > 0 && edge.fromMin !== null && minute >= edge.fromMin) index = at;
  });
  return index;
}

/**
 * The seven delay bands on the edges of the map's Delay classes: early, 0 to 2, 3 to 5,
 * 6 to 14, 15 to 29, 30 to 59 and 60 minutes or more. Each band keeps its minute bins for the
 * readout; shares are of all observed stops.
 */
export function delayBands(histogram: readonly StatsDelayBin[]): DelayBand[] {
  const groups = BAND_EDGES.map((): StatsDelayBin[] => []);
  for (const bin of histogram) groups[bandIndexOf(bin)]?.push(bin);
  const total = histogram.reduce((sum, bin) => sum + bin.count, 0);
  return BAND_EDGES.map((edge, index) => {
    const minutes = groups[index] ?? [];
    const count = minutes.reduce((sum, bin) => sum + bin.count, 0);
    return {
      ...edge,
      count,
      share: total === 0 ? 0 : count / total,
      className: delayClassOf(edge.fromMin === null ? -1 : edge.fromMin * 60),
      minutes,
    };
  });
}

const SHARE_CEILINGS = [0.5, 0.75, 1];

/** The top of the band axis: a share rounded up to 50, 75 or 100 %, a count to itself. */
export function bandScale(values: readonly number[], unit: "share" | "count"): number {
  const max = Math.max(0, ...values);
  if (unit === "count") return Math.max(1, Math.ceil(max));
  return SHARE_CEILINGS.find((ceiling) => max <= ceiling + 1e-9) ?? 1;
}

/** Whole minutes with a true minus sign, which is as wide as the plus and does not read as a hyphen. */
export function signedMinutes(minutes: number): string {
  return minutes < 0 ? `\u2212${-minutes}` : String(minutes);
}

export function binLabelMinutes(bin: StatsDelayBin): string {
  if (bin.fromS === null) return "";
  const minutes = signedMinutes(wholeDelayMinutes(bin.fromS));
  return bin.toS === null ? `${minutes}+` : minutes;
}

type StatsByCategory = StatsNetwork["byCategory"][number];

export const MAP_CATEGORIES = ["hsr", "ld", "night", "rfast", "reg", "sbahn"] as const;

export interface CategoryEntry {
  readonly category: StatsByCategory["category"];
  /** The answer's row, null for a map category that had no stops in the period. */
  readonly row: StatsByCategory | null;
}

/** Every map category in the legend order, then whatever else the answer carries. */
export function categoryEntries(rows: readonly StatsByCategory[]): CategoryEntry[] {
  const onMap = MAP_CATEGORIES.map((category) => ({
    category,
    row: rows.find((row) => row.category === category) ?? null,
  }));
  const other = rows
    .filter((row) => !(MAP_CATEGORIES as readonly (string | null)[]).includes(row.category))
    .map((row) => ({ category: row.category, row }));
  return [...onMap, ...other];
}

export function hourSeries(hours: readonly StatsHour[]): StatsHour[] {
  const byHour = new Map(hours.map((entry) => [entry.hour, entry]));
  return Array.from(
    { length: 24 },
    (_, hour) =>
      byHour.get(hour) ?? {
        hour,
        stops: 0,
        cancelled: 0,
        observedArrivals: 0,
        punctual6: null,
        meanDelayS: null,
      },
  );
}

const TENTHS_PER_SHARE = 1000;
const TIE_TOLERANCE = 1e-9;

/**
 * A share in percent with one decimal, rounded half up on its decimal digits. The API gives
 * shares with four decimals; the tolerance keeps a tie such as 0.4305 from falling to 43.0
 * through the binary error of 0.4305 times 1000.
 */
export function percentNumber(share: number): number {
  return Math.floor(share * TENTHS_PER_SHARE + 0.5 + TIE_TOLERANCE) / 10;
}

const percentSigns = new Map<Locale, string>();

/** The percent sign with the space the language puts before it: 12 % in German and French, 12% in English. */
export function percentSign(locale: Locale): string {
  let sign = percentSigns.get(locale);
  if (sign === undefined) {
    const parts = new Intl.NumberFormat(LOCALE_TAGS[locale], { style: "percent" }).formatToParts(
      0.12,
    );
    const at = parts.findIndex((part) => part.type === "percentSign");
    const before = parts[at - 1];
    sign = `${before?.type === "literal" ? before.value : ""}%`;
    percentSigns.set(locale, sign);
  }
  return sign;
}

/** A share above zero that one decimal would show as 0.0. */
export function isTinyShare(share: number): boolean {
  return share > 0 && percentNumber(share) === 0;
}

const SMALLEST_SHOWN_PERCENT = 0.1;

/** A share in percent; with `under`, a tiny but real share reads as under 0.1 and not as zero. */
export function percentOf(
  share: number | null,
  locale: Locale,
  under?: (value: string) => string,
): string | null {
  if (share === null) return null;
  const sign = percentSign(locale);
  if (under !== undefined && isTinyShare(share)) {
    return under(`${numberFormat(locale, 1).format(SMALLEST_SHOWN_PERCENT)}${sign}`);
  }
  return `${numberFormat(locale, 1).format(percentNumber(share))}${sign}`;
}

export type DurationParts =
  | { readonly unit: "min"; readonly value: number }
  | { readonly unit: "h"; readonly value: number; readonly minutes: number };

const MINUTES_UP_TO = 3600;

export function durationParts(seconds: number | null): DurationParts | null {
  if (seconds === null) return null;
  const size = Math.abs(seconds);
  if (size < MINUTES_UP_TO) return { unit: "min", value: Math.round(seconds / 6) / 10 };
  const sign = seconds < 0 ? -1 : 1;
  const whole = Math.floor(size / 60);
  return { unit: "h", value: sign * Math.floor(whole / 60), minutes: whole % 60 };
}

const PRODUCT_LINE = /^([A-Za-z]{1,4})\d*$/;

/**
 * The product letters the lines of a train number carry (IC35 gives IC), when every line that
 * has one agrees. Never guessed from the category: a number without a line stays a number.
 */
export function productOfLines(lines: readonly (string | null)[]): string | null {
  const products = new Set<string | null>();
  for (const line of lines) {
    if (line === null) continue;
    products.add(PRODUCT_LINE.exec(line)?.[1] ?? null);
  }
  const [only] = products;
  return products.size === 1 && only !== undefined ? only : null;
}

export type EmptyReason = "no-stops" | "no-realtime" | "no-arrivals";

/** Why a summary has no headline share: nothing ran, nothing was observed, or no arrival was. */
export function emptyReason(summary: StatsSummary): EmptyReason | null {
  if (summary.punctual6 !== null) return null;
  if (summary.stops === 0) return "no-stops";
  if (summary.observed === 0) return "no-realtime";
  return "no-arrivals";
}

export function durationText(
  seconds: number | null,
  locale: Locale,
  minutesWord: string,
): string | null {
  const parts = durationParts(seconds);
  if (parts === null) return null;
  switch (parts.unit) {
    case "min":
      return `${numberFormat(locale, 1).format(parts.value)} ${minutesWord}`;
    case "h":
      return `${numberFormat(locale, 0).format(parts.value)} h ${numberFormat(locale, 0).format(parts.minutes)} ${minutesWord}`;
  }
}

/** The service days of an answer with at least one stop: of all its runs for a train or line. */
export function daysWithData(data: StatsData): number {
  const days = "byDay" in data ? data.byDay : data.groups.flatMap((group) => group.byDay);
  return new Set(days.filter((day) => day.stops > 0).map((day) => day.day)).size;
}
