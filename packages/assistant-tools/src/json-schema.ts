import { z } from "zod";
import { LICENCE_URL } from "./result.ts";
import { CLEAN_TEXT } from "./text.ts";

export type JsonSchema = Record<string, unknown>;

/** The annotation that carries a Zod pattern outside the portable subset; validators ignore it. */
export const PATTERN_KEY = "x-pattern";

/**
 * Portable patterns stated beside a Zod pattern that uses Unicode property escapes. Each admits every
 * value its Zod pattern admits and refuses every control character (Unicode category Cc); the format,
 * private-use and surrogate characters it lets through are refused by Zod.
 */
const PORTABLE_FORMS: ReadonlyMap<string, string> = new Map([
  [CLEAN_TEXT.source, "^[^\\x00-\\x1f\\x7f-\\x9f]*$"],
  [LICENCE_URL.source, "^https:\\/\\/[^ \\x00-\\x1f\\x7f-\\x9f]+$"],
]);

/**
 * The JSON Schema of a Zod schema as the package emits it: draft 2020-12, written so that a client's
 * standard validator reads it as Zod does. The Zod schema stays the authority and checks every
 * result before a tool returns it; the emitted schema leaves out what validators read differently:
 * - a fixed-length tuple (the rows and column names of a table) keeps `prefixItems`, `minItems` and
 *   `maxItems` but not `items: false`, which a draft-07 reading (the v1 MCP TypeScript client) takes
 *   as "no items at all";
 * - a pattern outside the portable subset (`isPortablePattern`) moves to `x-pattern`, and `pattern`
 *   becomes its portable form where one is stated, else is left out.
 */
export function emittedJsonSchema(schema: z.ZodType, io: "input" | "output"): JsonSchema {
  return z.toJSONSchema(schema, {
    io,
    target: "draft-2020-12",
    override: ({ jsonSchema }) => portable(jsonSchema as JsonSchema),
  }) as JsonSchema;
}

function portable(node: JsonSchema): void {
  if (Array.isArray(node.prefixItems) && node.items === false) delete node.items;
  const pattern = node.pattern;
  if (typeof pattern !== "string" || isPortablePattern(pattern)) return;
  node[PATTERN_KEY] = pattern;
  const form = PORTABLE_FORMS.get(pattern);
  if (form === undefined) delete node.pattern;
  else node.pattern = form;
}

/** Repetition counts RE2 accepts. */
const MAX_REPEAT = 1000;
/** Characters with a meaning of their own outside a class. */
const META = new Set([..."^$\\.*+?()[]{}|"]);
/** What a backslash may escape: JavaScript with the u flag allows only these and, in a class, `-`. */
const ESCAPABLE = new Set([..."^$\\.*+?()[]{}|/"]);
const HEX = /^[0-9a-fA-F]$/;

class NotPortable extends Error {
  override readonly name = "NotPortable";
}

/** A printable character of the Basic Multilingual Plane: no control character, no surrogate. */
function literal(character: string | undefined): boolean {
  if (character === undefined || character.length !== 1) return false;
  const code = character.charCodeAt(0);
  if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return false;
  return code < 0xd800 || code > 0xdfff;
}

class Reader {
  private index = 0;
  private readonly text: string;

  constructor(text: string) {
    this.text = text;
  }

  peek(ahead = 0): string | undefined {
    return this.text[this.index + ahead];
  }

  take(): string {
    const character = this.text[this.index];
    if (character === undefined) throw new NotPortable("unexpected end");
    this.index += 1;
    return character;
  }

  atLast(): boolean {
    return this.index === this.text.length - 1;
  }

  done(): boolean {
    return this.index >= this.text.length;
  }
}

/** The code of an escaped character, or null for `\d`; anything else is not portable. */
function escaped(reader: Reader, inClass: boolean): number | null {
  const character = reader.take();
  if (character === "d") return null;
  if (character === "x") {
    const digits = `${reader.take()}${reader.take()}`;
    if (![...digits].every((digit) => HEX.test(digit)))
      throw new NotPortable("\\x needs two digits");
    return Number.parseInt(digits, 16);
  }
  if (ESCAPABLE.has(character) || (inClass && character === "-")) {
    return character.charCodeAt(0);
  }
  throw new NotPortable(`escape \\${character}`);
}

/** One end of a class item: its code, or null for `\d`. */
function classAtom(reader: Reader): number | null {
  const character = reader.take();
  if (character === "\\") return escaped(reader, true);
  if (character === "[" || character === "]" || !literal(character)) {
    throw new NotPortable(`class character ${JSON.stringify(character)}`);
  }
  if ("&~|-".includes(character) && reader.peek() === character) {
    throw new NotPortable("doubled set operator, a set operation in Python");
  }
  return character.charCodeAt(0);
}

function characterClass(reader: Reader): void {
  if (reader.peek() === "^") reader.take();
  let items = 0;
  for (;;) {
    if (reader.peek() === "]" && items > 0) {
      reader.take();
      return;
    }
    const start = classAtom(reader);
    if (reader.peek() === "-" && reader.peek(1) !== "]" && reader.peek(1) !== undefined) {
      reader.take();
      const end = classAtom(reader);
      if (start === null || end === null || end < start) throw new NotPortable("range");
    }
    items += 1;
  }
}

function count(reader: Reader): number {
  let digits = "";
  while (/[0-9]/.test(reader.peek() ?? "")) digits += reader.take();
  if (digits === "" || digits.length > 4) throw new NotPortable("repetition count");
  return Number(digits);
}

/**
 * The factor a quantifier repeats its atom by, as RE2 counts it (`{n,m}` by m, `{n,}` by n; `*`, `+`
 * and `?` by 1), or 1 without a quantifier.
 */
function quantifier(reader: Reader): number {
  const next = reader.peek();
  let factor = 1;
  if (next === "*" || next === "+" || next === "?") {
    reader.take();
  } else if (next === "{") {
    reader.take();
    const min = count(reader);
    let max = min;
    if (reader.peek() === ",") {
      reader.take();
      max = reader.peek() === "}" ? min : count(reader);
    }
    if (reader.take() !== "}" || min > MAX_REPEAT || max > MAX_REPEAT || max < min) {
      throw new NotPortable("repetition");
    }
    factor = Math.max(1, max);
  } else {
    return factor;
  }
  const after = reader.peek();
  if (after === "?" || after === "+" || after === "*" || after === "{") {
    throw new NotPortable("lazy, possessive or stacked quantifier");
  }
  return factor;
}

/** Parses one atom and gives the product of the repeat counts inside it (1 for a single character). */
function atom(reader: Reader): number {
  const character = reader.take();
  if (character === "(") {
    if (reader.peek() === "?") {
      reader.take();
      if (reader.take() !== ":") throw new NotPortable("group other than (?:");
    }
    const inner = alternation(reader);
    if (reader.take() !== ")") throw new NotPortable("unclosed group");
    return inner;
  }
  if (character === "[") {
    characterClass(reader);
    return 1;
  }
  if (character === "\\") {
    escaped(reader, false);
    return 1;
  }
  if (META.has(character) || !literal(character)) {
    throw new NotPortable(`character ${JSON.stringify(character)}`);
  }
  return 1;
}

/** The largest product of nested repeat counts in a sequence; RE2 refuses one above 1000. */
function sequence(reader: Reader): number {
  let largest = 1;
  for (;;) {
    const next = reader.peek();
    if (next === undefined || next === "|" || next === ")") return largest;
    if (next === "$" && reader.atLast()) return largest;
    const repeated = atom(reader) * quantifier(reader);
    if (repeated > MAX_REPEAT) throw new NotPortable("nested repetition over 1000");
    largest = Math.max(largest, repeated);
  }
}

function alternation(reader: Reader): number {
  let largest = sequence(reader);
  while (reader.peek() === "|") {
    reader.take();
    largest = Math.max(largest, sequence(reader));
  }
  return largest;
}

/**
 * Whether a pattern keeps to the regex subset JavaScript (with or without the u flag), Python's `re`
 * and RE2 share, so each compiles it and reads it alike: `^` only first and `$` only last; printable
 * characters of the Basic Multilingual Plane other than `^$\.*+?()[]{}|` as literals; the escapes
 * `\d`, `\xHH` and a backslash before one of `^$\.*+?()[]{}|/` (in a class also `-`); classes
 * `[...]` and `[^...]` of those with ascending ranges and without a nested `[` or a doubled `&&`,
 * `~~`, `||` or `--`; groups `(...)` and `(?:...)`; alternation `|`; the quantifiers `*`, `+`, `?`,
 * `{n}`, `{n,}` and `{n,m}` with counts up to 1000, also when multiplied through nested groups as RE2
 * counts them, never lazy or stacked.
 */
export function isPortablePattern(pattern: string): boolean {
  const reader = new Reader(pattern);
  try {
    if (reader.peek() === "^") reader.take();
    alternation(reader);
    if (reader.peek() === "$") reader.take();
    return reader.done();
  } catch (error) {
    if (error instanceof NotPortable) return false;
    throw error;
  }
}
