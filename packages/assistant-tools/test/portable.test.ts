import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isPortablePattern, PATTERN_KEY } from "../src/json-schema.ts";

/**
 * Every emitted JSON Schema in `schemas/` read the way a client's validator reads it. A client may
 * use Ajv in its 2020 or its draft-07 class, Python's `jsonschema` or a validator built on RE2, so
 * the schemas keep to what all of them read alike. What this
 * cannot see: patterns are checked against a stated subset, not compiled in Python or RE2 (no
 * Python is set up in the CI job that runs this); the subset still reads alike only up to known
 * lenient differences, as `\d` matching other digits in Python and `$` matching before a final
 * newline there; and keywords are checked by name, not by every validator's reading of them.
 */

const SCHEMAS = new URL("../schemas/", import.meta.url);
const NOT_SCHEMAS = new Set(["sizes.json", "tools.json"]);

/** Every keyword an emitted schema may use; anything else needs a reason and a place here. */
const KEYWORDS = new Set([
  "$schema",
  "type",
  "description",
  "properties",
  "additionalProperties",
  "required",
  "items",
  "prefixItems",
  "minItems",
  "maxItems",
  "anyOf",
  "oneOf",
  "const",
  "enum",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "minLength",
  "maxLength",
  "pattern",
  "format",
  "x-third-party-text",
  "x-own-text",
  "x-decimals",
  PATTERN_KEY,
]);
const FORMATS = new Set(["date-time", "date", "uuid"]);
const SUBSCHEMA = new Set(["items", "additionalProperties"]);
const SUBSCHEMA_LISTS = new Set(["prefixItems", "anyOf", "oneOf"]);

type Node = Record<string, unknown>;

interface Finding {
  readonly path: string;
  readonly problem: string;
}

/** What is wrong with one keyword of a schema node, if anything. */
function problemOf(key: string, value: unknown, node: Node, root: boolean): string | null {
  if (!KEYWORDS.has(key)) return `keyword ${key}`;
  if (key === "$schema" && (!root || value !== "https://json-schema.org/draft/2020-12/schema")) {
    return "$schema other than 2020-12 at the root";
  }
  if (key === "format" && !FORMATS.has(value as string)) return `format ${String(value)}`;
  if (key === "pattern" && !(typeof value === "string" && isPortablePattern(value))) {
    return `pattern ${String(value)}`;
  }
  if (key === "items" && value === false && "prefixItems" in node) {
    return "items: false beside prefixItems";
  }
  return null;
}

/** The subschemas a keyword holds, with their paths. */
function subschemas(key: string, value: unknown, at: string): [Node, string][] {
  if (key === "properties") {
    return Object.entries(value as Record<string, Node>).map(([name, property]) => [
      property,
      `${at}/${name}`,
    ]);
  }
  if (SUBSCHEMA.has(key) && typeof value === "object" && value !== null)
    return [[value as Node, at]];
  if (SUBSCHEMA_LISTS.has(key)) return (value as Node[]).map((item, i) => [item, `${at}/${i}`]);
  return [];
}

function inspect(node: Node, path: string, root: boolean, out: Finding[]): void {
  for (const [key, value] of Object.entries(node)) {
    const at = `${path}/${key}`;
    const problem = problemOf(key, value, node, root);
    if (problem !== null) out.push({ path: at, problem });
    for (const [child, childPath] of subschemas(key, value, at)) {
      inspect(child, childPath, false, out);
    }
  }
}

const files = readdirSync(SCHEMAS).filter(
  (file) => file.endsWith(".json") && !NOT_SCHEMAS.has(file),
);

it("reads every emitted schema: the inputs, outputs, error result, ledger snapshot and notice", () => {
  expect(files.length).toBe(19);
});

describe.each(files)("the emitted schema %s", (file) => {
  const schema = JSON.parse(readFileSync(new URL(file, SCHEMAS), "utf8")) as Node;

  it("has no multipleOf, no items: false beside prefixItems, only portable patterns and allowed keywords and formats", () => {
    const findings: Finding[] = [];
    inspect(schema, "", true, findings);
    expect(findings).toEqual([]);
  });
});

describe("the portable pattern subset", () => {
  it.each([
    "^[A-Z]{2}$",
    "^\\/api\\/v1\\/[A-Za-z0-9/{}_.-]+$",
    "^[0-9A-Za-zÄÖÜäöüß+ -]{1,16}$",
    "^[^\\x00-\\x1f\\x7f-\\x9f]*$",
    "^([0-9a-f]{8}-[0-9a-f]{4}|0{8})$",
    "^(?:\\d{4}-\\d{2}|x)?$",
    "^[A-Z]{2}(-[A-Z0-9]{1,3})?$",
    "a{2,}b{0,1000}",
    "^(a{10}){100}$",
    "^(?:a{2}|b{500}){2}(c{999})+$",
  ])("admits %s", (pattern) => {
    expect(isPortablePattern(pattern)).toBe(true);
  });

  it.each([
    ["Unicode property escape", "^[\\p{L}]+$"],
    ["negated property escape", "^\\P{Cc}$"],
    ["code point escape", "^\\u{1F600}$"],
    ["four-digit escape (not in RE2)", "^\\u0041$"],
    ["lookahead", "^(?=a)a$"],
    ["negative lookahead", "^(?!a)b$"],
    ["lookbehind", "^(?<=a)b$"],
    ["named group", "^(?<n>a)$"],
    ["Python named group", "^(?P<n>a)$"],
    ["backreference", "^(a)\\1$"],
    ["named backreference", "^(?<n>a)\\k<n>$"],
    ["inline flag", "^(?i)a$"],
    ["word boundary", "\\bword\\b"],
    ["class shorthand that differs", "^\\s+$"],
    ["word class that differs", "^\\w+$"],
    ["dot", "^a.b$"],
    ["POSIX class", "^[[:alpha:]]+$"],
    ["Python set operation", "^[a-z--b]$"],
    ["intersection", "^[a-z&&b]$"],
    ["repetition over 1000", "^a{1001}$"],
    ["nested repetition over 1000 (RE2: invalid repetition size)", "(a{1000}){1000}"],
    ["three nested repetitions over 1000", "((a{100}){100}){100}"],
    ["nested repetition over 1000 in one branch", "^(?:x|(?:a{2}){501})$"],
    ["nested open repetition over 1000", "^(a{2,}){501}$"],
    ["lazy quantifier", "^a+?$"],
    ["possessive quantifier", "^a++$"],
    ["escaped dash outside a class (refused with the u flag)", "^a\\-b$"],
    ["escaped letter", "^\\q$"],
    ["anchor inside", "^a$b$"],
    ["descending range", "^[z-a]$"],
    ["control character", "^a\u0000$"],
    ["astral character", "^😀$"],
    ["unbalanced group", "^(a$"],
    ["empty class", "^[]$"],
  ])("refuses a %s: %s", (_name, pattern) => {
    expect(isPortablePattern(pattern)).toBe(false);
  });

  it("states a Zod pattern it moved out of the subset as x-pattern", () => {
    const moved: string[] = [];
    for (const file of files) {
      JSON.stringify(JSON.parse(readFileSync(new URL(file, SCHEMAS), "utf8")), (key, value) => {
        if (key === PATTERN_KEY) moved.push(value as string);
        return value;
      });
    }
    expect(moved.length).toBe(135);
    expect(moved.every((pattern) => !isPortablePattern(pattern))).toBe(true);
  });
});
