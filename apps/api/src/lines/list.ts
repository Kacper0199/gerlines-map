import { TRAIN_CATEGORIES, type TrainCategory } from "@gerlines/schema";
import type { LineSort, LineSummary, LinesAnswer } from "@gerlines/schema/lines";
import { allowedEdits, editDistance } from "../search/edits.ts";
import { compactOf, tokensOf, wordsOf } from "../search/fold.ts";
import type { CatalogueLine, LineCatalogue } from "./catalogue.ts";

export interface LineFilter {
  readonly q?: string | undefined;
  readonly categories?: readonly TrainCategory[] | undefined;
  readonly land?: string | undefined;
  readonly operator?: string | undefined;
  /** Only lines with a trip on the service day. */
  readonly running?: boolean | undefined;
  readonly sort: LineSort;
}

interface Words {
  readonly compactNames: readonly string[];
  readonly strong: readonly string[];
  readonly weak: readonly string[];
}

const OPERATOR_FACETS_MAX = 40;
const RANK = new Map<string, number>(TRAIN_CATEGORIES.map((code, rank) => [code, rank]));
const collator = new Intl.Collator("de", { numeric: true, sensitivity: "base" });
const wordCache = new WeakMap<CatalogueLine, Words>();

function wordsOfLine(line: CatalogueLine, catalogue: LineCatalogue): Words {
  const held = wordCache.get(line);
  if (held) return held;
  const { summary } = line;
  const words: Words = {
    compactNames: [...new Set([compactOf(summary.name), compactOf(summary.rawName)])],
    strong: [
      ...tokensOf(summary.name),
      ...tokensOf(summary.rawName),
      ...summary.termini.flatMap(({ name }) => tokensOf(name)),
      ...summary.operators.flatMap(({ name }) => (name === null ? [] : tokensOf(name))),
    ],
    weak: [
      ...new Set([...line.stops].flatMap((stop) => tokensOf(catalogue.places[stop]?.name ?? ""))),
    ],
  };
  wordCache.set(line, words);
  return words;
}

function wordScore(word: string, words: readonly string[]): number {
  let best = 0;
  const edits = allowedEdits(word);
  for (const candidate of words) {
    if (candidate === word) return 3;
    if (word.length >= 2 && candidate.startsWith(word)) best = Math.max(best, 2);
    else if (edits > 0 && best < 1 && editDistance(word, candidate, edits) <= edits) best = 1;
  }
  return best;
}

/**
 * How well a line answers a typed text: its name written any way first (`re1`, `RE 1`, `ice11`), else every word found
 * among its name, ends and operators (strong) or its stops (weak), by prefix or with the typos search allows; 0 when
 * a word is found nowhere.
 */
export function matchScore(line: CatalogueLine, catalogue: LineCatalogue, q: string): number {
  const words = wordsOfLine(line, catalogue);
  const typed = compactOf(q);
  if (words.compactNames.includes(typed)) return 1000;
  let score = 0;
  for (const word of wordsOf(q)) {
    const strong = wordScore(word, words.strong);
    const weak = strong === 3 ? 0 : wordScore(word, words.weak);
    if (strong === 0 && weak === 0) return 0;
    score += Math.max(strong * 10, weak * 3);
  }
  return score;
}

const rankOf = (summary: LineSummary) => RANK.get(summary.category) ?? RANK.size;

/** Lines known by a number alone (DELFI's ICE line 4) come after those that name their product. */
const withoutProduct = ({ name }: LineSummary) => Number(/^\d+$/.test(name));

const ORDERS: Readonly<Record<LineSort, (a: LineSummary, b: LineSummary) => number>> = {
  relevance: (a, b) =>
    Number(a.foreign) - Number(b.foreign) ||
    rankOf(a) - rankOf(b) ||
    Number(a.tripsToday === 0) - Number(b.tripsToday === 0) ||
    withoutProduct(a) - withoutProduct(b) ||
    collator.compare(a.name, b.name),
  name: (a, b) => collator.compare(a.name, b.name),
  trips: (a, b) => b.tripsToday - a.tripsToday,
  length: (a, b) => (b.lengthKm ?? 0) - (a.lengthKm ?? 0),
};

type FilterName = "categories" | "land" | "operator" | "running";

function passes(summary: LineSummary, filter: LineFilter, without?: FilterName): boolean {
  const { categories, land, operator, running } = filter;
  return (
    (without === "categories" || !categories || categories.includes(summary.category)) &&
    (without === "land" || !land || summary.lands.includes(land)) &&
    (without === "operator" || !operator || summary.operators.some(({ id }) => id === operator)) &&
    (!running || summary.tripsToday > 0)
  );
}

function tally<T>(items: readonly T[], keysOf: (item: T) => readonly string[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const item of items) {
    for (const key of new Set(keysOf(item))) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}

function facetsOf(lines: readonly LineSummary[], filter: LineFilter): LinesAnswer["facets"] {
  const names = new Map(
    lines.flatMap(({ operators }) =>
      operators.flatMap(({ id, name }) => (id && name ? [[id, name] as const] : [])),
    ),
  );
  return {
    categories: tally(
      lines.filter((line) => passes(line, filter, "categories")),
      ({ category }) => [category],
    )
      .map(([category, count]) => ({ category: category as TrainCategory, lines: count }))
      .sort((a, b) => (RANK.get(a.category) ?? 0) - (RANK.get(b.category) ?? 0)),
    lands: tally(
      lines.filter((line) => passes(line, filter, "land")),
      ({ lands }) => lands,
    ).map(([land, count]) => ({ land, lines: count })),
    operators: tally(
      lines.filter((line) => passes(line, filter, "operator")),
      ({ operators }) => operators.flatMap(({ id, name }) => (id && name ? [id] : [])),
    )
      .slice(0, OPERATOR_FACETS_MAX)
      .map(([id, count]) => ({ id, name: names.get(id) ?? id, lines: count })),
  };
}

/** The lines that match, in order, with the counts beside each filter. */
export function listLines(
  catalogue: LineCatalogue,
  filter: LineFilter,
): { readonly lines: LineSummary[]; readonly facets: LinesAnswer["facets"] } {
  const { q } = filter;
  const scored = catalogue.lines.flatMap((line) => {
    const score = q === undefined ? 1 : matchScore(line, catalogue, q);
    return score === 0 ? [] : [{ summary: line.summary, score }];
  });
  const order = ORDERS[filter.sort];
  const lines = scored
    .filter(({ summary }) => passes(summary, filter))
    .sort(
      (a, b) =>
        (filter.sort === "relevance" ? b.score - a.score : 0) ||
        order(a.summary, b.summary) ||
        b.summary.tripsToday - a.summary.tripsToday ||
        (a.summary.id < b.summary.id ? -1 : 1),
    )
    .map(({ summary }) => summary);
  return {
    lines,
    facets: facetsOf(
      scored.map(({ summary }) => summary),
      filter,
    ),
  };
}
