import {
  ALL_TOOLS,
  type ToolDefinition,
  type ToolResult,
  thirdPartyStrings,
} from "@gerlines/assistant-tools";
import type { TurnCall } from "./resolve.ts";

/**
 * Names that reach an answer through the tool results and the id ledger (stations, operators,
 * lines, train numbers, headsigns, sources and their licences): the model writes them as they
 * stand, and nothing inside them is a bare number. They are third-party text: never read as a
 * reference or an instruction.
 */
export interface Names {
  /**
   * Every third-party string with a letter, as a whole name: exempt only where it stands exactly as
   * the result holds it (case and a hyphen or a space aside), never a part of it.
   */
  readonly spans: readonly string[];
  /** A category word and a number that occur together in the results: `ice 104`, `re 17420`. */
  readonly pairs: ReadonlySet<string>;
  /** Train numbers of the results, exempt after a train word (Zug 17420) or right after a line name (RE7 17420). */
  readonly trainNumbers: ReadonlySet<string>;
  /** Line names of the results that are a number alone, exempt after a line word (Linie 28). */
  readonly lineNumbers: ReadonlySet<string>;
}

/** Longest name kept: the tool package cuts names at 80 characters and notices at 300. */
const NAME_MAX = 300;

const PLATFORM_FIELDS = new Set([
  "platform",
  "platformScheduled",
  "platformActual",
  "scheduledPlatform",
]);
const IDENTIFIER = /^([A-Za-z]{1,6})\s?([0-9]{1,6}[A-Za-z]?)$/;
const DIGITS = /^[0-9]{1,6}[A-Za-z]?$/;

/** The product letters that stand before a number of each category, as the results name categories. */
export const PRODUCTS_OF: Readonly<Record<string, readonly string[]>> = {
  hsr: ["ice", "tgv", "rj", "rjx", "ece", "ec", "frecciarossa"],
  ld: ["ic", "ec", "ecx", "en", "nj", "flx", "d", "ice"],
  night: ["en", "nj", "d"],
  rfast: ["re", "ire", "mex", "rex", "re"],
  reg: ["rb", "re"],
  sbahn: ["s"],
  urban: ["u", "str", "tram"],
  bus: ["bus"],
  other: [],
};

/** Words before a train number of the results: Zug 17420, train 17420, pociąg 17420, Nr. 17420. */
export const TRAIN_WORDS = new Set([
  "train",
  "zug",
  "zuges",
  "zugs",
  "zugnummer",
  "pociag",
  "pociagu",
  "pociagiem",
  "number",
  "nr",
  "nummer",
  "numer",
  "numerze",
]);

/** Words before a line name of the results that is a number alone: Linie 28, line 28, linia 28. */
export const LINE_WORDS = new Set(["line", "linie", "linia", "linii"]);

const matchers = new Map<string, RegExp>();

const LETTER_DIGIT = /(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/u;

/** A part of a name as a pattern, a hyphen or spaces allowed where a letter meets a digit: RE7, RE 7, RE-7. */
function partPattern(part: string): string {
  return part
    .split(LETTER_DIGIT)
    .map((piece) => piece.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"))
    .join("[-\\s]*");
}

/**
 * A case-insensitive matcher of a name as a whole word, at the offsets of the original text. A
 * hyphen and a run of spaces count as one gap between its words, and a letter and a digit may meet
 * with or without one (RE7, RE 7, RE-7).
 */
export function nameMatcher(name: string): RegExp {
  let matcher = matchers.get(name);
  if (matcher === undefined) {
    const parts = name.split(/[\s-]+/).filter((part) => part !== "");
    const escaped = parts
      .map((part, index) => {
        if (index === 0) return partPattern(part);
        const meets = LETTER_DIGIT.test(`${parts[index - 1]?.slice(-1)}${part.slice(0, 1)}`);
        return `${meets ? "[-\\s]*" : "[-\\s]+"}${partPattern(part)}`;
      })
      .join("");
    matcher = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "giu");
    matchers.set(name, matcher);
  }
  return matcher;
}

export function foldName(word: string): string {
  return word.normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[łŁ]/g, "l").toLowerCase();
}

interface Collected {
  readonly spans: Set<string>;
  readonly pairs: Set<string>;
  readonly trainNumbers: Set<string>;
  readonly lineNumbers: Set<string>;
}

function addSpan(into: Collected, text: string): void {
  const trimmed = text.trim();
  if (trimmed.length >= 2 && trimmed.length <= NAME_MAX && /\p{L}/u.test(trimmed))
    into.spans.add(trimmed);
}

/** A line or product name with its number (RE7, ICE 104) as a pair of its letters and digits. */
function addIdentifier(into: Collected, text: string): void {
  const parts = IDENTIFIER.exec(text.trim());
  if (!parts) return;
  const word = (parts[1] ?? "").toLowerCase();
  const digits = (parts[2] ?? "").toLowerCase();
  into.pairs.add(`${word} ${digits}`);
  if (TRAIN_WORDS.has(word)) into.trainNumbers.add(digits);
}

/** The identifiers of one record of the results: its train number with its category and product. */
function addRecord(into: Collected, record: Readonly<Record<string, unknown>>): void {
  const number = [record.trainNumber, record.number].find(
    (value): value is string => typeof value === "string" && DIGITS.test(value),
  );
  const line = typeof record.line === "string" ? record.line : null;
  if (line !== null) {
    if (DIGITS.test(line)) into.lineNumbers.add(line.toLowerCase());
    else addIdentifier(into, line);
  }
  if (number === undefined) return;
  const digits = number.toLowerCase();
  into.trainNumbers.add(digits);
  const words = [
    ...(typeof record.category === "string" ? (PRODUCTS_OF[record.category] ?? []) : []),
    ...(typeof record.productName === "string" ? [foldName(record.productName)] : []),
    ...(line !== null ? [foldName(line.replace(/[0-9]+[A-Za-z]?$/, "").trim())] : []),
  ];
  for (const word of words) if (word !== "") into.pairs.add(`${word} ${digits}`);
}

function visitRows(into: Collected, value: unknown, field: string): void {
  if (Array.isArray(value)) {
    for (const item of value) visitRows(into, item, field);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const record = value as Record<string, unknown>;
  addRecord(into, record);
  for (const [key, item] of Object.entries(record)) {
    if (typeof item === "string" && key === "lines") addIdentifier(into, item);
    else if (typeof item === "object") visitRows(into, item, key);
  }
}

const rowCache = new WeakMap<object, ToolResult<unknown> | null>();

/** The row form of a call's result, made once per result object. */
export function rowsOfCall(
  tool: ToolDefinition,
  result: ToolResult<unknown>,
): ToolResult<unknown> | null {
  if (typeof result !== "object" || result === null) return null;
  if (rowCache.has(result)) return rowCache.get(result) ?? null;
  let rows: ToolResult<unknown> | null = null;
  try {
    const expanded = tool.rows(result);
    rows = expanded.ok ? expanded : null;
  } catch {
    rows = null;
  }
  rowCache.set(result, rows);
  return rows;
}

function fieldOfPath(result: unknown, path: string): string {
  let node: unknown = result;
  let field = "";
  let columns: readonly string[] | null = null;
  let inRows = 0;
  for (const part of path.split(".")) {
    if (inRows === 2 && columns) return columns[Number(part)] ?? field;
    if (typeof node !== "object" || node === null) return field;
    const record = node as Record<string, unknown>;
    if (part === "rows" && Array.isArray(record.columns)) {
      columns = record.columns as string[];
      inRows = 1;
    } else if (inRows === 1) inRows = 2;
    else if (!/^\d+$/.test(part)) field = part;
    node = record[part];
  }
  return field;
}

function addSources(into: Collected, result: ToolResult<unknown>): void {
  if (!result.ok) return;
  for (const source of result.provenance.sources) {
    for (const text of [
      source.name,
      source.attribution,
      source.licence,
      source.licenceUrl,
      ...source.holders,
    ]) {
      if (text) addSpan(into, text);
    }
  }
}

/** The names of tool results, as the refusal of bare numbers reads them, with names from the ledger. */
export function namesOf(calls: readonly TurnCall[], extra: readonly string[] = []): Names {
  const into: Collected = {
    spans: new Set(),
    pairs: new Set(),
    trainNumbers: new Set(),
    lineNumbers: new Set(),
  };
  for (const call of calls) {
    const tool = ALL_TOOLS.find((item) => item.name === call.tool);
    const result = call.result as ToolResult<unknown>;
    if (!tool || typeof result !== "object" || result === null || result.ok !== true) continue;
    for (const item of thirdPartyStrings(tool, result)) {
      if (!PLATFORM_FIELDS.has(fieldOfPath(result, item.path))) addSpan(into, item.text);
    }
    addSources(into, result);
    const rows = rowsOfCall(tool, result);
    if (rows?.ok) visitRows(into, rows.data, "");
  }
  for (const text of extra) {
    addSpan(into, text);
    addIdentifier(into, text);
  }
  return {
    spans: [...into.spans].sort((a, b) => b.length - a.length),
    pairs: into.pairs,
    trainNumbers: into.trainNumbers,
    lineNumbers: into.lineNumbers,
  };
}

/** Longest question read for identifiers. */
export const QUESTION_MAX = 2000;

const QUESTION_IDENTIFIER =
  /(?<![\p{L}.])([\p{L}.]{1,12})\s?(\p{L}{0,4}\d{1,6}[A-Za-z]?)(?![\p{L}\p{N}])/gu;

/**
 * Train and line numbers the question itself names after a category or a train word (ICE 705,
 * Zug 17420), as names: the answer may repeat each one, after the same word.
 */
export function questionIdentifiers(question: string): string[] {
  const found: string[] = [];
  for (const match of question.slice(0, QUESTION_MAX).matchAll(QUESTION_IDENTIFIER)) {
    const word = foldName((match[1] ?? "").replace(/\.$/, ""));
    const isCategory = Object.values(PRODUCTS_OF).some((words) => words.includes(word));
    if (!(isCategory || TRAIN_WORDS.has(word) || LINE_WORDS.has(word))) continue;
    const id = match[2] ?? "";
    found.push(`${word} ${id}`);
    if (/\p{L}/u.test(id)) found.push(id);
  }
  return found;
}
