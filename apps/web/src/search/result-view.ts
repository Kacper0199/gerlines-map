import type {
  SearchKind,
  SearchLine,
  SearchResult,
  SearchStation,
  SearchTrain,
} from "@gerlines/schema/search";
import type { CategoryKey } from "@gerlines/ui";

export const GROUP_ORDER: readonly SearchKind[] = ["train", "line", "station", "place"];

export interface ResultGroup {
  readonly kind: SearchKind;
  readonly results: readonly { readonly result: SearchResult; readonly index: number }[];
}

/**
 * Results grouped by kind, groups ordered by their best result (the API ranks best first) after the
 * kind an errand asks for, each result with its place in the keyboard order, which runs through the
 * groups as drawn.
 */
export function groupResults(results: readonly SearchResult[], first?: SearchKind): ResultGroup[] {
  const kinds: SearchKind[] = [];
  if (first !== undefined && results.some((result) => result.kind === first)) kinds.push(first);
  for (const result of results) if (!kinds.includes(result.kind)) kinds.push(result.kind);
  let index = 0;
  return kinds.map((kind) => ({
    kind,
    results: results
      .filter((result) => result.kind === kind)
      .map((result) => ({ result, index: index++ })),
  }));
}

export function flatOrder(groups: readonly ResultGroup[]): SearchResult[] {
  return groups.flatMap((group) => group.results.map((entry) => entry.result));
}

const NAMED: ReadonlySet<string> = new Set(["hsr", "ld", "night", "rfast", "reg", "sbahn"]);

export function categoryKeyOf(category: string, foreign = false): CategoryKey {
  if (foreign) return "foreign";
  return NAMED.has(category) ? (category as CategoryKey) : "reg";
}

/** A DB long-distance line is a bare number (ICE 11 is `11`): its product goes first, or else the word Line. */
export function lineTitleOf(line: SearchLine, numbered: (line: string) => string): string {
  if (!/^\d+$/.test(line.line)) return line.line;
  return line.productName === null ? numbered(line.line) : `${line.productName} ${line.line}`;
}

type ChipStation = Pick<SearchStation, "lines" | "linesOmitted">;

/** The first `count` line chips of a station and how many more it has, those the API left out included. */
export function stationChipsOf(
  station: ChipStation,
  count = station.lines.length,
): { readonly shown: readonly string[]; readonly more: number } {
  const shown = station.lines.slice(0, count);
  return { shown, more: station.lines.length - shown.length + (station.linesOmitted ?? 0) };
}

/** The lines of a result in words: the first ones by name, and how many more there are. */
export function chipSummaryOf(
  station: ChipStation,
  count: number,
  andMore: (lines: string, more: number) => string,
): string {
  const { shown, more } = stationChipsOf(station, count);
  const lines = shown.join(", ");
  return more > 0 ? andMore(lines, more) : lines;
}

export type TrainTiming = "running" | "later" | "ended" | "timetable";

export function trainTimingOf(train: SearchTrain, nowMs: number | null): TrainTiming {
  if (nowMs === null) return "timetable";
  if (Date.parse(train.departure) > nowMs) return "later";
  return Date.parse(train.arrival) >= nowMs ? "running" : "ended";
}
