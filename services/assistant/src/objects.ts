import { type AssistantChunk, type Locale, OBJECTS_MAX } from "@gerlines/assistant-contract";
import { foldName, nameMatcher, PRODUCTS_OF, type TurnCall } from "@gerlines/assistant-grounding";
import type { LedgerEntry } from "@gerlines/assistant-tools";
import { z } from "zod";

type Item = {
  kind: "train" | "station" | "line" | "stat";
  id: string;
  label: string;
  at: { start: number; end: number; text: string } | null;
};

const NAME_MIN = 3;
const LETTER = /\p{L}/u;
const LABEL_MAX = 200;

const STAT_WORDS: Readonly<Record<Locale, { of: (name: string) => string; network: string }>> = {
  en: { of: (name) => `Statistics of ${name}`, network: "Germany" },
  de: { of: (name) => `Statistik von ${name}`, network: "Deutschland" },
  pl: { of: (name) => `Statystyki dla ${name}`, network: "Niemcy" },
};

const TRAIN_WORDS: Readonly<Record<Locale, string>> = { en: "train", de: "Zug", pl: "pociąg" };

/**
 * The words an entry stands under in an answer: a line by its short name, others by their label. A
 * train known by its number alone stands under its product and number (ICE 788) or the train word
 * and number (train 17420); a number alone is never marked.
 */
function namesOf(entry: LedgerEntry, locale: Locale): string[] {
  const name = entry.kind === "line" ? entry.line : entry.label;
  const named = name.length >= NAME_MIN && LETTER.test(name) ? [name] : [];
  if (entry.kind !== "train" || !entry.number) return named;
  const products = entry.category ? (PRODUCTS_OF[entry.category] ?? []) : [];
  const forms = [...products.map((product) => product.toUpperCase()), TRAIN_WORDS[locale]].map(
    (word) => `${word} ${entry.number}`,
  );
  return [...new Set([...named, ...forms])];
}

/** A name as the text may write it: case, spaces and hyphens aside (RE7, RE 7, re-7). */
function keyOf(name: string): string {
  return foldName(name).replace(/[\s-]+/g, "");
}

/**
 * Every place a ledger name stands in the text. A name that several entries share (two RE5 runs of
 * one board) is held but not marked: a chip that may open the wrong train is worse than none.
 * Longer names first, so a name inside a longer one is not marked.
 */
function mentions(text: string, entries: readonly LedgerEntry[], locale: Locale): Item[] {
  const named = entries.flatMap((entry) => {
    if (entry.kind !== "train" && entry.kind !== "station" && entry.kind !== "line") return [];
    return namesOf(entry, locale).map((name) => ({ entry, name }));
  });
  const owners = new Map<string, Set<string>>();
  for (const { entry, name } of named) {
    const key = keyOf(name);
    owners.set(key, (owners.get(key) ?? new Set()).add(entry.id));
  }
  const taken: { start: number; end: number; item: Item | null }[] = [];
  const free = (start: number, end: number) =>
    taken.every((held) => end <= held.start || start >= held.end);
  for (const { entry, name } of named.toSorted((a, b) => b.name.length - a.name.length)) {
    const shared = (owners.get(keyOf(name))?.size ?? 0) > 1;
    const matcher = nameMatcher(name);
    matcher.lastIndex = 0;
    for (const match of text.matchAll(matcher)) {
      const start = match.index;
      const end = start + match[0].length;
      if (!free(start, end)) continue;
      const item: Item = {
        kind: entry.kind as Item["kind"],
        id: entry.id,
        label: entry.label.slice(0, LABEL_MAX),
        at: { start, end, text: match[0] },
      };
      taken.push({ start, end, item: shared ? null : item });
    }
  }
  return taken
    .flatMap((held) => (held.item === null ? [] : [held.item]))
    .toSorted((a, b) => (a.at?.start ?? 0) - (b.at?.start ?? 0));
}

const Stated = z.looseObject({
  ok: z.literal(true),
  data: z.looseObject({
    scope: z.enum(["network", "land", "station", "train", "line"]),
    subject: z
      .looseObject({
        land: z.looseObject({ code: z.string(), name: z.string() }).optional(),
        station: z.looseObject({ station: z.string() }).optional(),
        number: z.string().optional(),
        line: z.string().optional(),
      })
      .nullable()
      .optional(),
  }),
});

function statOf(call: TurnCall, entries: readonly LedgerEntry[], locale: Locale): Item | null {
  if (call.tool !== "stats") return null;
  const parsed = Stated.safeParse(call.result);
  if (!parsed.success) return null;
  const { scope, subject } = parsed.data.data;
  const words = STAT_WORDS[locale];
  const item = (id: string, name: string): Item => ({
    kind: "stat",
    id,
    label: words.of(name).slice(0, LABEL_MAX),
    at: null,
  });
  if (scope === "network") return item("network", words.network);
  if (scope === "land" && subject?.land) {
    return item(`land:${subject.land.code}`, subject.land.name);
  }
  if (scope === "station" && subject?.station) {
    const handle = subject.station.station;
    const entry = entries.find((held) => held.kind === "station" && held.handle === handle);
    return entry ? item(`station:${entry.id}`, entry.label) : null;
  }
  if (scope === "train" && subject?.number) return item(`train:${subject.number}`, subject.number);
  if (scope === "line" && subject?.line) return item(`line:${subject.line}`, subject.line);
  return null;
}

/**
 * The trains, stations and lines an answer names, where it names them, and the statistics its
 * results came from. Built by code from the id ledger and the tool results after the answer
 * passed; a model never chooses an id here. Null when the answer names nothing.
 */
export function objectsChunk(
  text: string,
  entries: readonly LedgerEntry[],
  calls: readonly TurnCall[],
  locale: Locale,
): AssistantChunk | null {
  const stats = new Map<string, Item>();
  for (const call of calls) {
    const stat = statOf(call, entries, locale);
    if (stat && !stats.has(stat.id)) stats.set(stat.id, stat);
  }
  const items = [...mentions(text, entries, locale), ...stats.values()].slice(0, OBJECTS_MAX);
  if (items.length === 0) return null;
  return { type: "data-objects", id: "objects", data: { items } };
}
