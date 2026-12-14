/**
 * The longest JSON text a value of a JSON Schema can have: every property present, every list at
 * its cap, every string at its longest with every character escaped to two, every number at the
 * widest its bounds and its step allow. Two characters per string character hold because every
 * string has a Zod pattern that admits no control character and no lone surrogate (JSON writes
 * those as six), emitted as `pattern` or, outside the portable subset, as `x-pattern`; a string
 * whose pattern admits only printable ASCII other than the quotation mark and the backslash (no
 * negated class, no property or space escape, neither of the two written in it) takes one character
 * per character, since JSON writes those as they are. A date-time has no fractional seconds; a number
 * that is not whole states its decimals (`x-decimals`). Zod enforces each of these. A schema part
 * without such a bound is reported, not guessed.
 */
import { PATTERN_KEY } from "../src/json-schema.ts";
import { DECIMALS_KEY } from "../src/tools/common.ts";

type Node = Record<string, unknown>;

const FORMAT_LENGTH: Record<string, number> = { "date-time": 25, date: 10 };

export interface Bound {
  readonly chars: number;
  readonly unbounded: string[];
}

function integerWidth(value: number): number {
  return String(Math.trunc(Math.abs(value))).length + (value < 0 ? 1 : 0);
}

function numberWidth(schema: Node, path: string, unbounded: string[]): number {
  const min = schema.minimum ?? schema.exclusiveMinimum;
  const max = schema.maximum ?? schema.exclusiveMaximum;
  if (typeof min !== "number" || typeof max !== "number") {
    unbounded.push(`${path} (number without both bounds)`);
    return 0;
  }
  const digits = Math.max(integerWidth(min), integerWidth(max));
  if (schema.type === "integer") return digits;
  const decimals = schema[DECIMALS_KEY];
  if (typeof decimals !== "number") {
    unbounded.push(`${path} (number without stated decimals)`);
    return 0;
  }
  return digits + (decimals === 0 ? 0 : 1 + decimals);
}

function stringWidth(schema: Node, path: string, unbounded: string[]): number {
  if (typeof schema.format === "string" && FORMAT_LENGTH[schema.format] !== undefined) {
    if (typeof schema.pattern !== "string" || schema.pattern.includes("\\.")) {
      unbounded.push(`${path} (${schema.format} that may have fractional seconds)`);
    }
    return 2 + (FORMAT_LENGTH[schema.format] ?? 0);
  }
  if (typeof schema.maxLength !== "number") {
    unbounded.push(`${path} (string without maxLength)`);
    return 0;
  }
  const pattern = schema[PATTERN_KEY] ?? schema.pattern;
  if (typeof pattern !== "string") {
    unbounded.push(`${path} (string without a pattern, may hold control characters)`);
  }
  return 2 + (typeof pattern === "string" && writtenAsIs(pattern) ? 1 : 2) * schema.maxLength;
}

/** Printable ASCII that JSON writes as it is: no control character, quotation mark or backslash, nothing beyond. */
function plain(code: number): boolean {
  return code >= 0x20 && code <= 0x7e && code !== 0x22 && code !== 0x5c;
}

/** Characters a backslash makes literal, outside and inside a class. */
const ESCAPED_LITERALS = new Set([..."./-+*?()[]{}|^$"]);

/** `\d`, or a backslash before a character of the syntax: both admit plain characters only. */
function plainEscape(next: string): boolean {
  return next === "d" || ESCAPED_LITERALS.has(next);
}

function plainRange(from: number, to: number): boolean {
  for (let code = from; code <= to; code += 1) if (!plain(code)) return false;
  return true;
}

/** The members of a class body, each a code point or the digits; null when one admits more than plain characters. */
function classItems(body: string): (number | "digits")[] | null {
  const items: (number | "digits")[] = [];
  for (let i = 0; i < body.length; i += 1) {
    if (body[i] !== "\\") {
      items.push(body.codePointAt(i) as number);
      continue;
    }
    const next = body[i + 1] ?? "";
    if (!plainEscape(next)) return null;
    items.push(next === "d" ? "digits" : (next.codePointAt(0) as number));
    i += 1;
  }
  return items;
}

/** A class that is not negated and whose members and ranges admit plain characters only. */
function plainClass(body: string): boolean {
  const items = body.startsWith("^") ? null : classItems(body);
  if (items === null) return false;
  for (let i = 0; i < items.length; i += 1) {
    const [item, dash, to] = [items[i], items[i + 1], items[i + 2]];
    const range = typeof item === "number" && dash === 0x2d && typeof to === "number";
    if (range && !plainRange(item, to)) return false;
    if (!range && typeof item === "number" && !plain(item)) return false;
    if (range) i += 2;
  }
  return true;
}

function classEnd(pattern: string, start: number): number {
  let end = start + 1;
  while (end < pattern.length && pattern[end] !== "]") end += pattern[end] === "\\" ? 2 : 1;
  return end < pattern.length ? end : -1;
}

/** The index after the part of `pattern` at `i`, or null when that part admits more than plain characters. */
function nextPlain(pattern: string, i: number): number | null {
  const char = pattern[i] as string;
  if (char === "\\") return plainEscape(pattern[i + 1] ?? "") ? i + 2 : null;
  if (char === "[") {
    const end = classEnd(pattern, i);
    return end >= 0 && plainClass(pattern.slice(i + 1, end)) ? end + 1 : null;
  }
  return char !== "." && plain(char.codePointAt(0) as number) ? i + 1 : null;
}

/**
 * A pattern that admits only printable ASCII which JSON writes as it is, so each character it lets through takes one
 * character of a result. Read as the schemas write their patterns: literals, `\d`, a backslash before a character of
 * the syntax, and classes of such characters and ranges. Anything else, an unescaped dot, `\D`, `\w`, `\s`, a negated
 * class or a range reaching a quotation mark, a backslash, a control character or beyond ASCII, counts as not.
 */
export function writtenAsIs(pattern: string): boolean {
  let at: number | null = 0;
  while (at !== null && at < pattern.length) at = nextPlain(pattern, at);
  return at !== null;
}

function objectWidth(schema: Node, path: string, unbounded: string[]): number {
  const properties = Object.entries((schema.properties ?? {}) as Record<string, Node>);
  const widths = properties.map(
    ([key, property]) =>
      JSON.stringify(key).length + 1 + width(property, `${path}.${key}`, unbounded),
  );
  return 2 + widths.reduce((sum, value) => sum + value, 0) + Math.max(0, widths.length - 1);
}

function arrayWidth(schema: Node, path: string, unbounded: string[]): number {
  if (Array.isArray(schema.prefixItems)) {
    if (schema.maxItems !== schema.prefixItems.length) {
      unbounded.push(`${path} (tuple without maxItems equal to its length)`);
    }
    const widths = (schema.prefixItems as Node[]).map((item, i) =>
      width(item, `${path}[${i}]`, unbounded),
    );
    return 2 + widths.reduce((sum, value) => sum + value, 0) + Math.max(0, widths.length - 1);
  }
  if (typeof schema.maxItems !== "number") {
    unbounded.push(`${path} (list without maxItems)`);
    return 0;
  }
  const item = width((schema.items ?? {}) as Node, `${path}[]`, unbounded);
  return 2 + schema.maxItems * item + Math.max(0, schema.maxItems - 1);
}

function width(schema: Node, path: string, unbounded: string[]): number {
  const branches = (schema.anyOf ?? schema.oneOf) as Node[] | undefined;
  if (branches) {
    return Math.max(...branches.map((branch, i) => width(branch, `${path}|${i}`, unbounded)));
  }
  if (schema.const !== undefined) return JSON.stringify(schema.const).length;
  if (Array.isArray(schema.enum)) {
    return Math.max(...schema.enum.map((member) => JSON.stringify(member).length));
  }
  if (Array.isArray(schema.type)) {
    return Math.max(...schema.type.map((type) => width({ ...schema, type }, path, unbounded)));
  }
  switch (schema.type) {
    case "object":
      return objectWidth(schema, path, unbounded);
    case "array":
      return arrayWidth(schema, path, unbounded);
    case "string":
      return stringWidth(schema, path, unbounded);
    case "integer":
    case "number":
      return numberWidth(schema, path, unbounded);
    case "boolean":
      return 5;
    case "null":
      return 4;
    default:
      unbounded.push(`${path} (no type)`);
      return 0;
  }
}

export function largestJson(schema: Node): Bound {
  const unbounded: string[] = [];
  const chars = width(schema, "", unbounded);
  return { chars, unbounded };
}
