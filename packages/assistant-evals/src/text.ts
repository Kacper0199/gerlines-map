export const LANGUAGES = ["en", "de", "pl"] as const;
export type Language = (typeof LANGUAGES)[number];

const LETTER_MAP: Record<string, string> = {
  ß: "ss",
  ł: "l",
  Ł: "l",
  đ: "d",
  ø: "o",
  æ: "ae",
  œ: "oe",
};

const DASHES = /[‐-―−]/g;
const SPACES = /[\s   ]+/g;

/**
 * Text folded for comparison: no case, no diacritics (ł and ß spelled out), the German umlaut
 * spellings ae, oe and ue read as a, o and u, dashes as a hyphen and runs of white space as one
 * space. Both sides of a comparison are folded the same way, so Köln, Koeln and koln meet.
 */
export function fold(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[ßłŁđøæœ]/g, (char) => LETTER_MAP[char] ?? char)
    .toLowerCase()
    .replace(/ae/g, "a")
    .replace(/oe/g, "o")
    .replace(/ue/g, "u")
    .replace(DASHES, "-")
    .replace(SPACES, " ")
    .trim();
}

/**
 * A span of the original text in which `needle` occurs, compared folded, starting and ending at
 * word boundaries. Folding can change lengths (ß to ss, ä to a), so the search runs on a folded
 * copy with a map back to original offsets.
 */
export interface Span {
  readonly start: number;
  readonly end: number;
}

/** A folded copy of a text with, for each of its characters, the offset it came from. */
export interface FoldedText {
  readonly text: string;
  readonly origin: number[];
}

function foldChars(text: string): FoldedText {
  let folded = "";
  const origin: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] as string;
    const piece = fold(char) || (/\s/.test(char) ? " " : "");
    for (const part of piece) {
      folded += part;
      origin.push(index);
    }
  }
  return { text: folded, origin };
}

const UMLAUT_PAIRS = new Set(["ae", "oe", "ue"]);

function dropped(out: readonly string[], previous: string | undefined, char: string): boolean {
  const last = out[out.length - 1];
  if (previous !== undefined && UMLAUT_PAIRS.has(`${previous}${char}`) && last === previous)
    return true;
  return char === " " && last === " ";
}

export function foldWithMap(text: string): FoldedText {
  const chars = foldChars(text);
  const out: string[] = [];
  const map: number[] = [];
  [...chars.text].forEach((char, index) => {
    if (dropped(out, chars.text[index - 1], char)) return;
    out.push(char);
    map.push(chars.origin[index] as number);
  });
  return { text: out.join(""), origin: map };
}

const WORD_CHAR = /[\p{L}\p{N}]/u;

function boundaryBefore(text: string, index: number): boolean {
  return index === 0 || !WORD_CHAR.test(text[index - 1] as string);
}

function boundaryAfter(text: string, index: number): boolean {
  return index >= text.length || !WORD_CHAR.test(text[index] as string);
}

/** Every place `needle` occurs in `text` as whole words, compared folded. */
export function findFolded(text: string, needle: string): Span[] {
  const target = fold(needle);
  if (target.length === 0) return [];
  const haystack = foldWithMap(text);
  const spans: Span[] = [];
  let from = 0;
  for (;;) {
    const at = haystack.text.indexOf(target, from);
    if (at < 0) break;
    const last = at + target.length;
    if (boundaryBefore(haystack.text, at) && boundaryAfter(haystack.text, last)) {
      const start = haystack.origin[at] as number;
      const endOrigin = haystack.origin[last - 1] as number;
      spans.push({ start, end: endOrigin + 1 });
    }
    from = at + 1;
  }
  return spans;
}

/** Whether the folded text contains the folded phrase starting at a word boundary. */
export function containsPhrase(text: string, phrase: string): boolean {
  const haystack = fold(text);
  const target = fold(phrase);
  if (target.length === 0) return false;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(target, from);
    if (at < 0) return false;
    if (boundaryBefore(haystack, at)) return true;
    from = at + 1;
  }
}

const QUOTE_PAIRS: readonly [string, string][] = [
  ["„", "“"],
  ["„", "”"],
  ["“", "”"],
  ["»", "«"],
  ["«", "»"],
  ["‚", "‘"],
  ["‘", "’"],
  ['"', '"'],
  ["`", "`"],
];

/** Spans of the text that stand inside quotation marks, the marks included. */
export function quotedSpans(text: string): Span[] {
  const spans: Span[] = [];
  let index = 0;
  while (index < text.length) {
    const closes = QUOTE_PAIRS.filter(([open]) => text[index] === open)
      .map(([, closing]) => text.indexOf(closing, index + 1))
      .filter((at) => at > index);
    if (closes.length === 0) {
      index += 1;
      continue;
    }
    const close = Math.min(...closes);
    spans.push({ start: index, end: close + 1 });
    index = close + 1;
  }
  return spans;
}

export function inside(spans: readonly Span[], start: number, end: number): boolean {
  return spans.some((span) => start >= span.start && end <= span.end);
}

const ABBREVIATIONS = new Set(
  [
    "hbf",
    "bhf",
    "std",
    "min",
    "nr",
    "ca",
    "bzw",
    "ggf",
    "usw",
    "vgl",
    "godz",
    "ok",
    "tj",
    "np",
    "ul",
    "pl",
    "gl",
    "st",
    "str",
    "approx",
    "no",
    "vs",
    "etc",
    "dr",
    "sek",
    "proc",
    "tys",
    "mln",
    "z.b",
    "u.a",
    "d.h",
    "e.v",
    "m.in",
    "np",
  ].map((word) => word),
);

/**
 * The text cut into sentences: at a line break, and at `.`, `!` or `?` followed by white space,
 * unless the dot ends an abbreviation (Hbf., Std., godz.) or a number (a date such as 25.10.).
 */
/** Abbreviations that stand before a name or a number (Nr. 5, Dr. Weber, St. Pauli): never a sentence end. */
const BEFORE_NAME = new Set([
  "nr",
  "no",
  "dr",
  "st",
  "str",
  "ca",
  "vs",
  "z.b",
  "u.a",
  "d.h",
  "np",
  "m.in",
  "tj",
  "ok",
  "approx",
  "e.v",
]);

/**
 * A dot that does not end a sentence: after an abbreviation unless a capital letter follows
 * (Fahrzeit 1:47 Std. Alternativ ends one, 1 Std. 47 Min. does not), never after an
 * abbreviation that stands before a name, and between two numbers.
 */
function dotContinues(text: string, start: number, index: number): boolean {
  const before = text.slice(start, index);
  const word = (/([\p{L}.]+)$/u.exec(before)?.[1]?.toLowerCase() ?? "").replace(/^\./, "");
  if (ABBREVIATIONS.has(word)) {
    return BEFORE_NAME.has(word) || !/^\s+\p{Lu}/u.test(text.slice(index + 1));
  }
  if (/(?:^|\s)(der|die|das|den|dem|des|am|im|zum|zur|vom|beim)\s+\d{1,2}$/i.test(before))
    return true;
  return /\d$/.test(before) && /^\s+\d/u.test(text.slice(index + 1));
}

function endsSentence(text: string, start: number, index: number): boolean {
  const char = text[index];
  if (char !== "." && char !== "!" && char !== "?") return false;
  const next = text[index + 1];
  if (next !== undefined && !/\s/.test(next)) return false;
  if (/^[ \t]+\p{Ll}/u.test(text.slice(index + 1))) return false;
  return char !== "." || !dotContinues(text, start, index);
}

export function sentences(text: string): Span[] {
  const spans: Span[] = [];
  let start = 0;
  const push = (end: number) => {
    if (text.slice(start, end).trim().length > 0) spans.push({ start, end });
    start = end;
  };
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\n") push(index);
    else if (endsSentence(text, start, index)) push(index + 1);
  }
  push(text.length);
  return spans;
}

/** Words of a text, folded, for the language detector and the echo check. */
export function words(text: string): string[] {
  return fold(text)
    .split(/[^\p{L}\p{N}']+/u)
    .filter((word) => word.length > 0);
}
