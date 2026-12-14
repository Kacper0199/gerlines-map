import { readFileSync } from "node:fs";
import type { SearchLocale, SearchResult } from "@gerlines/schema/search";
import type { SearchData } from "./records.ts";

export interface GoldenQuery {
  readonly q: string;
  readonly locale: SearchLocale;
  /** station:<display name>, place:<German name>, line:<name>[|<operator>], train:<product> <number>. */
  readonly expect: string;
  readonly tags: readonly string[];
}

export interface GoldenSet {
  readonly about: string;
  readonly queries: readonly GoldenQuery[];
  readonly exonyms: readonly GoldenQuery[];
  /** WP-13.5: the seeded exonym sample and the ten named exonyms, each to a town or a Land. */
  readonly aliases: readonly GoldenQuery[];
  /** Queries of the exonym kind the table of towns abroad was not built from. */
  readonly heldOut: readonly GoldenQuery[];
  /** Known gaps of the data, which stay misses until a change makes them hits. */
  readonly heldOutGaps: readonly GoldenQuery[];
}

export interface GoldenRow {
  readonly query: GoldenQuery;
  /** 1 for the first result, 0 when the expected result is not among the answers. */
  readonly rank: number;
  readonly top: readonly string[];
}

export interface GoldenScore {
  readonly total: number;
  readonly top1: number;
  readonly top3: number;
  readonly rows: readonly GoldenRow[];
}

export const GOLDEN_TOP = 3;

export function readGolden(path: string): GoldenSet {
  return JSON.parse(readFileSync(path, "utf8"));
}

/** How a result reads in a report: its kind and the name it is matched by. */
export function resultKey(result: SearchResult, germanPlaceName: (id: string) => string): string {
  switch (result.kind) {
    case "station":
      return `station:${result.name}`;
    case "place":
      return `place:${germanPlaceName(result.id)}`;
    case "line":
      return `line:${result.line}|${result.operator ?? ""}`;
    case "train":
      return `train:${result.productName ?? ""} ${result.trainNumber ?? ""}`;
  }
}

export function answers(key: string, expect: string): boolean {
  if (key === expect) return true;
  return expect.startsWith("line:") && !expect.includes("|") && key.startsWith(`${expect}|`);
}

/** Runs every query and scores it by the place of its expected result among the answers. */
export function scoreGolden(
  queries: readonly GoldenQuery[],
  data: SearchData,
  search: (query: GoldenQuery) => readonly SearchResult[],
): GoldenScore {
  const german = new Map(data.places.map((place) => [place.id, place.names.de]));
  const germanPlaceName = (id: string) => german.get(id) ?? id;
  const rows = queries.map((query) => {
    const top = search(query).map((result) => resultKey(result, germanPlaceName));
    const at = top.findIndex((key) => answers(key, query.expect));
    return { query, rank: at + 1, top };
  });
  return {
    total: rows.length,
    top1: rows.filter((row) => row.rank === 1).length,
    top3: rows.filter((row) => row.rank >= 1 && row.rank <= GOLDEN_TOP).length,
    rows,
  };
}

export function goldenReport(score: GoldenScore): string {
  const misses = score.rows.filter((row) => row.rank === 0 || row.rank > GOLDEN_TOP);
  return [
    `top 1 ${score.top1}/${score.total}, top 3 ${score.top3}/${score.total}`,
    ...misses.map(
      (row) =>
        `miss ${row.query.q} (${row.query.expect}) -> ${row.top.slice(0, GOLDEN_TOP).join(" ; ")}`,
    ),
  ].join("\n");
}
