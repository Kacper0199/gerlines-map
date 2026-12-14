import { describe, expect, it } from "vitest";
import { z } from "zod";
import { emittedJsonSchema, PATTERN_KEY } from "../src/json-schema.ts";
import { ErrorResult } from "../src/result.ts";
import { CLEAN_TEXT } from "../src/text.ts";
import { minutes, percentage, tenths } from "../src/tools/common.ts";
import { TOOLS } from "../src/tools/index.ts";
import { largestJson, writtenAsIs } from "./bound.ts";

describe.each(TOOLS.map((tool) => ({ name: tool.name, tool })))(
  "the bound of $name",
  ({ tool }) => {
    const bound = largestJson(emittedJsonSchema(tool.output, "output"));

    it("caps every list, string and number of its result", () => {
      expect(bound.unbounded).toEqual([]);
    });

    it("states the largest result its schema allows as its ceiling", () => {
      expect(bound.chars).toBe(tool.budget.ceilingChars);
    });

    it("orders its budgets: typical, worst, ceiling", () => {
      expect(tool.budget.typicalChars).toBeLessThanOrEqual(tool.budget.worstChars);
      expect(tool.budget.worstChars).toBeLessThanOrEqual(tool.budget.ceilingChars);
    });
  },
);

/** Characters JSON writes escaped or as more than one character: a quotation mark, a backslash, a letter beyond ASCII. */
const ESCAPED = ['"', "\\", "é"];

/** A string the pattern matches: each part once where it may be, its first alternative and the first of a class. */
function sampleOf(pattern: string): string {
  const reading = { pattern, at: 0 };
  return alternatives(reading);
}

interface Reading {
  readonly pattern: string;
  at: number;
}

function quantifier(reading: Reading): [number, number] {
  const char = reading.pattern[reading.at];
  if (char === "?" || char === "*" || char === "+") {
    reading.at += 1;
    return [char === "+" ? 1 : 0, Number.POSITIVE_INFINITY];
  }
  if (char !== "{") return [1, 1];
  const end = reading.pattern.indexOf("}", reading.at);
  const [low = "0", high] = reading.pattern.slice(reading.at + 1, end).split(",");
  reading.at = end + 1;
  const min = Number(low);
  if (high === undefined) return [min, min];
  return [min, high === "" ? Number.POSITIVE_INFINITY : Number(high)];
}

function classSample(reading: Reading): string {
  const { pattern } = reading;
  const escaped = pattern[reading.at + 1] === "\\";
  const first = pattern[reading.at + (escaped ? 2 : 1)] ?? "";
  while (pattern[reading.at] !== "]") reading.at += pattern[reading.at] === "\\" ? 2 : 1;
  reading.at += 1;
  return escaped && first === "d" ? "0" : first;
}

function atom(reading: Reading): string {
  const char = reading.pattern[reading.at] as string;
  if (char === "[") return classSample(reading);
  if (char === "(") {
    reading.at += reading.pattern.startsWith("(?:", reading.at) ? 3 : 1;
    const inner = alternatives(reading);
    reading.at += 1;
    return inner;
  }
  if (char === "\\") {
    reading.at += 2;
    const next = reading.pattern[reading.at - 1] as string;
    return next === "d" ? "0" : next;
  }
  reading.at += 1;
  return char === "^" || char === "$" ? "" : char;
}

function sequence(reading: Reading): string {
  let out = "";
  while (
    reading.at < reading.pattern.length &&
    reading.pattern[reading.at] !== "|" &&
    reading.pattern[reading.at] !== ")"
  ) {
    const part = atom(reading);
    const [min, max] = quantifier(reading);
    out += part.repeat(Math.max(min, Math.min(1, max)));
  }
  return out;
}

function alternatives(reading: Reading): string {
  const first = sequence(reading);
  while (reading.pattern[reading.at] === "|") {
    reading.at += 1;
    sequence(reading);
  }
  return first;
}

function patternsOf(node: unknown, found: Set<string>): Set<string> {
  if (Array.isArray(node)) for (const item of node) patternsOf(item, found);
  else if (node !== null && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if ((key === PATTERN_KEY || key === "pattern") && typeof value === "string") found.add(value);
      else patternsOf(value, found);
    }
  }
  return found;
}

describe("a string pattern counted one character a character", () => {
  it.each([
    "^[A-Za-z0-9.+-]{1,80}(?: (?:AND|OR|WITH) [A-Za-z0-9.+-]{1,80}){0,3}$",
    String.raw`^\d{4}-\d{2}$`,
    String.raw`^v\.\d+(?:-[a-z]+)?$`,
    "^[a-z0-9][a-z0-9-]{0,79}$",
  ])("admits %s, which takes none of the characters JSON escapes", (pattern) => {
    expect(writtenAsIs(pattern)).toBe(true);
    const sample = sampleOf(pattern);
    const regex = new RegExp(pattern, "u");
    expect(regex.test(sample)).toBe(true);
    for (let at = 0; at < sample.length; at += 1) {
      for (const char of ESCAPED) {
        expect(regex.test(`${sample.slice(0, at)}${char}${sample.slice(at + 1)}`)).toBe(false);
      }
    }
  });

  it.each([
    ["an unescaped dot", "^.{1,5}$"],
    ["a digit's complement", String.raw`^\D{1,5}$`],
    ["a word character's complement", String.raw`^\W{1,5}$`],
    ["a space's complement", String.raw`^\S{1,5}$`],
    ["a range of all printable ASCII", "^[ -~]{1,5}$"],
    ["a range across the quotation mark", "^[!-#]{1,5}$"],
    ["a range across the backslash", "^[Z-a]{1,5}$"],
    ["a range beyond ASCII", "^[a-ü]{1,5}$"],
    ["a negated class", "^[^a]{1,5}$"],
    ["a quotation mark", '^[a"]{1,5}$'],
    ["a backslash", String.raw`^[a\\]{1,5}$`],
    ["a letter beyond ASCII", "^[aé]{1,5}$"],
  ])("refuses %s, which admits one of them", (_what, pattern) => {
    expect(writtenAsIs(pattern)).toBe(false);
    const regex = new RegExp(pattern, "u");
    expect(ESCAPED.some((char) => regex.test(char))).toBe(true);
  });

  it("refuses the free text pattern and a class of everything but control characters", () => {
    expect(writtenAsIs(CLEAN_TEXT.source)).toBe(false);
    expect(writtenAsIs(String.raw`^[^\x00-\x1f]*$`)).toBe(false);
  });

  it("holds for every pattern the tools' results count one character a character", () => {
    const patterns = new Set<string>();
    for (const tool of TOOLS) patternsOf(emittedJsonSchema(tool.output, "output"), patterns);
    const counted = [...patterns].filter(writtenAsIs);
    expect(counted.length).toBeGreaterThan(0);
    for (const pattern of counted) {
      const sample = sampleOf(pattern);
      const regex = new RegExp(pattern, "u");
      expect(regex.test(sample), pattern).toBe(true);
      for (let at = 0; at < sample.length; at += 1) {
        for (const char of ESCAPED) {
          expect(regex.test(`${sample.slice(0, at)}${char}${sample.slice(at + 1)}`), pattern).toBe(
            false,
          );
        }
      }
    }
  });
});

it("caps the error result too", () => {
  const bound = largestJson(emittedJsonSchema(ErrorResult, "output"));
  expect(bound.unbounded).toEqual([]);
  expect(bound.chars).toBeLessThan(8_000);
});

it("finds a list without a cap", () => {
  const schema = z.toJSONSchema(z.object({ names: z.array(z.string().max(3)) }));
  expect(largestJson(schema as Record<string, unknown>).unbounded).toEqual([
    ".names (list without maxItems)",
  ]);
});

it("takes a tuple as bounded only when its stated length is fixed, since items: false is not emitted", () => {
  const fixed = emittedJsonSchema(
    z.strictObject({ row: z.tuple([z.boolean(), z.null()]) }),
    "output",
  );
  expect(JSON.stringify(fixed)).not.toContain('"items":false');
  expect(largestJson(fixed).unbounded).toEqual([]);
  const open = { type: "array", prefixItems: [{ type: "boolean" }], minItems: 1 };
  expect(largestJson(open).unbounded).toEqual([" (tuple without maxItems equal to its length)"]);
});

describe("the one-decimal rule the bound assumes", () => {
  const schemas = { minutes, percentage, tenths: tenths(z.number().min(-1e5).max(1e5)) };

  it.each(Object.entries(schemas))(
    "in %s refuses a number one ulp or a hair off its tenth",
    (_name, schema) => {
      for (const value of [2.3000000000000003, 12.30000000001, 6.6000000000000005, 0.05, 1e-10]) {
        expect(schema.safeParse(value).success, String(value)).toBe(false);
      }
      for (const value of [Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(schema.safeParse(value).success, String(value)).toBe(false);
      }
    },
  );

  it.each(Object.entries(schemas))(
    "in %s admits every exact tenth, as Math.round(x * 10) / 10 gives it",
    (_name, schema) => {
      for (const value of [0, 2.3, 6.6, 0.1, 76.2, 12.3, 99.9, 100]) {
        expect(schema.safeParse(value).success, String(value)).toBe(true);
      }
      for (let units = -999; units <= 999; units += 1) {
        expect(schema.safeParse(units / 10).success).toBe(units >= 0 || schema !== percentage);
      }
    },
  );

  it("keeps every such number within its stated width: the JSON text has at most one decimal", () => {
    for (let units = -999_990; units <= 999_990; units += 37) {
      const text = JSON.stringify(units / 10);
      expect(text.split(".")[1]?.length ?? 0, text).toBeLessThanOrEqual(1);
    }
  });
});

it("counts the widest value of each kind", () => {
  const schema = z.toJSONSchema(
    z.strictObject({
      a: z.string().max(3).regex(CLEAN_TEXT),
      b: z.int().min(-10).max(100),
      c: z.boolean().nullable(),
      d: z.array(z.enum(["x", "yy"])).max(2),
      e: tenths(z.number().min(-0.5).max(99.9)),
    }),
  );
  const bound = largestJson(schema as Record<string, unknown>);
  expect(bound.unbounded).toEqual([]);
  expect(bound.chars).toBe(
    JSON.stringify({ a: "\\\\\\", b: 100, c: false, d: ["yy", "yy"], e: 99.9 }).length,
  );
});

it("finds a free string, a number without stated decimals and a time with fractional seconds", () => {
  const schema = z.toJSONSchema(
    z.strictObject({
      a: z.string().max(3),
      b: z.number().min(0).max(10),
      c: z.iso.datetime({ offset: true }),
    }),
  );
  expect(largestJson(schema as Record<string, unknown>).unbounded).toEqual([
    ".a (string without a pattern, may hold control characters)",
    ".b (number without stated decimals)",
    ".c (date-time that may have fractional seconds)",
  ]);
});
