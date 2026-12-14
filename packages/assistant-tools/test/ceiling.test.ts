import { describe, expect, it } from "vitest";
import { emittedJsonSchema, PATTERN_KEY } from "../src/json-schema.ts";
import { resultText } from "../src/result.ts";
import { DECIMALS_KEY } from "../src/tools/common.ts";
import { TOOLS } from "../src/tools/index.ts";

/**
 * Results built from each output schema: the largest it allows and many at random sizes. Every one
 * the schema accepts stays within the tool's ceiling, and every one with a control character, a
 * lone surrogate, fractional seconds or a number with more decimals than stated is refused.
 */

type Node = Record<string, unknown>;
type Random = () => number;
type Mode = "largest" | "random";

interface Leaf {
  readonly kind: "string" | "time" | "number" | "integer";
  readonly get: () => unknown;
  readonly set: (value: unknown) => void;
}

function seeded(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function pick<T>(items: readonly T[], random: Random): T {
  return items[Math.floor(random() * items.length)] as T;
}

function between(min: number, max: number, random: Random): number {
  return min + Math.floor(random() * (max - min + 1));
}

const TEXT_CHARACTERS = ["a", "Z", " ", '"', "\\", "/", "ä", "ß", "€", "<", "😀"];

/** Text the clean-text pattern admits, at most `max` UTF-16 units: quotes only when largest. */
function freeText(max: number, mode: Mode, random: Random): string {
  if (mode === "largest") return '"'.repeat(max);
  const target = between(0, max, random);
  let text = "";
  for (;;) {
    const character = pick(TEXT_CHARACTERS, random);
    if (text.length + character.length > target) return text;
    text += character;
  }
}

function fromSet(characters: string, min: number, max: number, mode: Mode, random: Random) {
  const length = mode === "largest" ? max : between(min, max, random);
  return Array.from({ length }, () => pick([...characters], random)).join("");
}

const ALNUM = "ABCabc0189";

/** A valid value of each pattern in the output schemas; a new pattern fails until it is added. */
const PATTERNS: Record<string, (max: number, mode: Mode, random: Random) => string> = {
  "^[^\\p{Cc}\\p{Cf}\\p{Co}\\p{Cs}]*$": freeText,
  "^https:\\/\\/[^\\s\\p{Cc}\\p{Cf}\\p{Co}\\p{Cs}]+$": (max, mode, random) =>
    `https://${mode === "largest" ? '"'.repeat(max - 8) : `x${freeText(max - 9, mode, random).replace(/\s/g, "")}`}`,
  "^[TSLPOJ][1-9][0-9]{0,3}$": (_max, mode, random) =>
    mode === "largest" ? "S9999" : `${pick([..."TSLPOJ"], random)}${between(1, 9999, random)}`,
  "^DE-[A-Z]{2}$": () => "DE-BY",
  "^[A-Z]{2}(-[A-Z0-9]{1,3})?$": (_max, mode, random) =>
    mode === "largest" ? "DE-ABC" : pick(["DE", "AT-9", "PL-ABC"], random),
  "^[A-Z]{2}$": () => "DE",
  "^[A-Za-z0-9.+-]{1,80}(?: (?:AND|OR|WITH) [A-Za-z0-9.+-]{1,80}){0,3}$": (max, mode, random) => {
    const id = (most: number) => fromSet(`${ALNUM}.+-`, 1, most, mode, random);
    if (mode === "largest") {
      return max > 85
        ? `${"A".repeat(80)} AND ${"B".repeat(Math.min(80, max - 85))}`
        : "A".repeat(Math.min(80, max));
    }
    const first = id(Math.min(80, max));
    const room = max - first.length - 5;
    return room > 0 && random() < 0.5
      ? `${first} ${pick(["AND", "OR"], random)} ${id(Math.min(80, room))}`
      : first;
  },
  "^\\d{4}-\\d{2}$": () => "2026-10",
  "^[0-9A-Za-z]{1,12}$": (max, mode, random) => fromSet(ALNUM, 1, Math.min(12, max), mode, random),
  "^[A-Za-z0-9|]{1,40}$": (max, mode, random) =>
    fromSet(`${ALNUM}|`, 1, Math.min(40, max), mode, random),
  "^\\/api\\/v1\\/[A-Za-z0-9/{}_.-]+$": (max, mode, random) =>
    `/api/v1/${fromSet(`${ALNUM}{}_.-`, 1, max - 8, mode, random)}`,
};

class Builder {
  readonly leaves: Leaf[] = [];
  readonly unknownPatterns = new Set<string>();
  private readonly mode: Mode;
  private readonly random: Random;

  constructor(mode: Mode, random: Random) {
    this.mode = mode;
    this.random = random;
  }

  build(schema: Node): unknown {
    const branches = (schema.anyOf ?? schema.oneOf) as Node[] | undefined;
    if (branches) return this.branch(branches);
    if (schema.const !== undefined) return schema.const;
    if (Array.isArray(schema.enum)) return this.member(schema.enum);
    if (Array.isArray(schema.type))
      return this.branch(schema.type.map((type) => ({ ...schema, type })));
    switch (schema.type) {
      case "object":
        return this.object(schema);
      case "array":
        return this.array(schema);
      case "string":
        return this.string(schema);
      case "integer":
      case "number":
        return this.number(schema);
      case "boolean":
        return this.mode === "largest" ? false : this.random() < 0.5;
      default:
        return null;
    }
  }

  private branch(branches: readonly Node[]): unknown {
    if (this.mode === "random") return this.build(pick(branches, this.random));
    const built = branches.map((branch) => {
      const builder = new Builder("largest", this.random);
      return { value: builder.build(branch), builder };
    });
    built.sort((a, b) => JSON.stringify(b.value).length - JSON.stringify(a.value).length);
    const chosen = built[0];
    if (!chosen) return null;
    this.leaves.push(...chosen.builder.leaves);
    for (const pattern of chosen.builder.unknownPatterns) this.unknownPatterns.add(pattern);
    return chosen.value;
  }

  private member(members: readonly unknown[]): unknown {
    if (this.mode === "random") return pick(members, this.random);
    return [...members].sort((a, b) => JSON.stringify(b).length - JSON.stringify(a).length)[0];
  }

  private object(schema: Node): Record<string, unknown> {
    const required = new Set((schema.required ?? []) as string[]);
    const out: Record<string, unknown> = {};
    for (const [key, property] of Object.entries(
      (schema.properties ?? {}) as Record<string, Node>,
    )) {
      if (!required.has(key) && this.mode === "random" && this.random() < 0.3) continue;
      const value = this.build(property);
      out[key] = value;
      this.track(property, out, key);
    }
    return out;
  }

  private array(schema: Node): unknown[] {
    if (Array.isArray(schema.prefixItems)) {
      const out: unknown[] = [];
      (schema.prefixItems as Node[]).forEach((item, i) => {
        out.push(this.build(item));
        this.track(item, out, i);
      });
      return out;
    }
    const max = schema.maxItems as number;
    const min = (schema.minItems as number | undefined) ?? 0;
    const length =
      this.mode === "largest" ? max : this.random() < 0.3 ? max : between(min, max, this.random);
    const item = (schema.items ?? {}) as Node;
    const out: unknown[] = [];
    for (let i = 0; i < length; i += 1) {
      out.push(this.build(item));
      this.track(item, out, i);
    }
    return out;
  }

  private track(
    schema: Node,
    container: Record<string, unknown> | unknown[],
    key: string | number,
  ) {
    const value = (container as Record<string | number, unknown>)[key];
    const types = [schema.type].flat();
    let kind: Leaf["kind"] | null = null;
    if (typeof value === "string" && schema.enum === undefined && schema.const === undefined) {
      kind = schema.format === "date-time" ? "time" : "string";
    } else if (typeof value === "number") {
      kind = types.includes("integer") ? "integer" : "number";
    }
    if (kind === null) return;
    this.leaves.push({
      kind,
      get: () => (container as Record<string | number, unknown>)[key],
      set: (next) => {
        (container as Record<string | number, unknown>)[key] = next;
      },
    });
  }

  private string(schema: Node): string {
    if (schema.format === "date-time") return "2026-10-25T17:03:00+01:00";
    if (schema.format === "date") return "2026-10-25";
    const max = (schema.maxLength as number | undefined) ?? 0;
    const pattern = (schema[PATTERN_KEY] ?? schema.pattern) as string | undefined;
    const make = pattern === undefined ? undefined : PATTERNS[pattern];
    if (!make) {
      this.unknownPatterns.add(pattern ?? "(none)");
      return "";
    }
    return make(max, this.mode, this.random);
  }

  private number(schema: Node): number {
    const integer = schema.type === "integer";
    const scale = integer ? 1 : 10 ** (schema[DECIMALS_KEY] as number);
    const low =
      typeof schema.exclusiveMinimum === "number"
        ? Math.floor(schema.exclusiveMinimum * scale) + 1
        : Math.ceil((schema.minimum as number) * scale);
    const high =
      typeof schema.exclusiveMaximum === "number"
        ? Math.ceil(schema.exclusiveMaximum * scale) - 1
        : Math.floor((schema.maximum as number) * scale);
    const units =
      this.mode === "random" ? between(low, high, this.random) : widest(low, high, scale);
    return units / scale;
  }
}

/** The value in step units whose JSON text is longest. */
function widest(low: number, high: number, scale: number): number {
  const candidates = [low, low + 1, high, high - 1].filter(
    (units) => units >= low && units <= high,
  );
  return candidates.sort((a, b) => String(b / scale).length - String(a / scale).length)[0] ?? low;
}

const HOSTILE_CHARACTERS = ["\u0000", "\u0007", "\u001f", "\u007f", "\u0085", "\ud800", "‮"];

function hostile(leaf: Leaf, random: Random): unknown {
  const value = leaf.get();
  switch (leaf.kind) {
    case "string": {
      const text = value as string;
      const at = between(0, text.length, random);
      return `${text.slice(0, at)}${pick(HOSTILE_CHARACTERS, random)}${text.slice(at)}`;
    }
    case "time":
      return (value as string).replace(/(:\d\d)(Z|[+-]\d\d:\d\d)$/, "$1.123456789$2");
    case "number":
    case "integer":
      return Math.trunc((value as number) / 1e9) + 0.05;
  }
}

const RANDOM_RESULTS = 60;
const MUTATIONS = 6;
const mutatedKinds = new Set<Leaf["kind"]>();
const movedNumbers = new Set<Leaf["kind"]>();

describe.each(TOOLS.map((tool) => ({ name: tool.name, tool })))(
  "the ceiling of $name",
  ({ tool }) => {
    const schema = emittedJsonSchema(tool.output, "output");

    it("is reached by the largest result its schema accepts, and not passed", () => {
      const builder = new Builder("largest", seeded(1));
      const largest = builder.build(schema);
      expect([...builder.unknownPatterns]).toEqual([]);
      const parsed = tool.output.safeParse(largest);
      expect(parsed.success, parsed.error?.issues[0]?.message).toBe(true);
      const chars = resultText(largest as never).length;
      expect(chars).toBeLessThanOrEqual(tool.budget.ceilingChars);
      expect(chars).toBeGreaterThan(tool.budget.ceilingChars * 0.9);
    });

    it("holds for results of random sizes, and refuses every one made larger by hostile text", () => {
      const random = seeded(tool.name.length * 7919);
      for (let n = 0; n < RANDOM_RESULTS; n += 1) {
        const builder = new Builder("random", random);
        const value = builder.build(schema);
        const parsed = tool.output.safeParse(value);
        expect(parsed.success, parsed.error?.issues[0]?.message).toBe(true);
        expect(resultText(value as never).length).toBeLessThanOrEqual(tool.budget.ceilingChars);
        for (let m = 0; m < MUTATIONS && builder.leaves.length > 0; m += 1) {
          const leaf = pick(builder.leaves, random);
          const original = leaf.get();
          leaf.set(hostile(leaf, random));
          mutatedKinds.add(leaf.kind);
          expect(tool.output.safeParse(value).success, `${leaf.kind} ${String(leaf.get())}`).toBe(
            false,
          );
          leaf.set(original);
        }
      }
    });

    it("refuses every number moved by 1e-12, whose JSON text would pass the stated width", () => {
      const random = seeded(tool.name.length * 104_729);
      for (let n = 0; n < RANDOM_RESULTS / 6; n += 1) {
        const builder = new Builder("random", random);
        const value = builder.build(schema);
        for (const leaf of builder.leaves) {
          if (leaf.kind !== "number" && leaf.kind !== "integer") continue;
          const original = leaf.get() as number;
          const moved = original + 1e-12;
          if (moved === original) continue;
          leaf.set(moved);
          movedNumbers.add(leaf.kind);
          expect(tool.output.safeParse(value).success, `${leaf.kind} ${moved}`).toBe(false);
          leaf.set(original);
        }
      }
    });
  },
);

it("made every kind of leaf hostile at least once", () => {
  expect([...mutatedKinds].sort()).toEqual(["integer", "number", "string", "time"]);
});

it("moved numbers of both kinds by 1e-12 at least once", () => {
  expect([...movedNumbers].sort()).toEqual(["integer", "number"]);
});

describe.each(Object.keys(PATTERNS))("the pattern %s", (pattern) => {
  it("refuses a control character, a lone surrogate or a direction mark anywhere", () => {
    const regex = new RegExp(pattern, "u");
    const make = PATTERNS[pattern];
    if (!make) throw new Error("no sample");
    const random = seeded(pattern.length);
    for (const sample of [make(40, "largest", random), make(40, "random", random)]) {
      expect(regex.test(sample), sample).toBe(true);
      for (const character of HOSTILE_CHARACTERS) {
        for (let at = 0; at <= sample.length; at += 1) {
          const text = `${sample.slice(0, at)}${character}${sample.slice(at)}`;
          expect(regex.test(text), JSON.stringify(text)).toBe(false);
        }
      }
    }
  });
});

/** Every Zod pattern that is emitted as `x-pattern` with a portable `pattern` beside it. */
function portableForms(node: unknown, out: Map<string, string>): Map<string, string> {
  if (Array.isArray(node)) {
    for (const item of node) portableForms(item, out);
  } else if (typeof node === "object" && node !== null) {
    const record = node as Node;
    const own = record[PATTERN_KEY];
    if (typeof own === "string" && typeof record.pattern === "string") out.set(own, record.pattern);
    for (const value of Object.values(record)) portableForms(value, out);
  }
  return out;
}

const FORMS = portableForms(
  TOOLS.map((tool) => emittedJsonSchema(tool.output, "output")),
  new Map(),
);

it("states a portable form beside the free-text and the licence URL pattern", () => {
  expect(FORMS.size).toBe(2);
});

describe.each([...FORMS])("the portable form of %s", (own, form) => {
  it("admits every sample of the Zod pattern, with and without the u flag, and refuses control characters", () => {
    const make = PATTERNS[own];
    if (!make) throw new Error("no sample");
    const random = seeded(own.length);
    for (const flags of ["", "u"]) {
      const regex = new RegExp(form, flags);
      for (let n = 0; n < 50; n += 1) {
        const sample = make(40, n === 0 ? "largest" : "random", random);
        expect(regex.test(sample), JSON.stringify(sample)).toBe(true);
        for (const character of ["\u0000", "\u0007", "\u001f", "\u007f", "\u0085"]) {
          expect(regex.test(`${sample}${character}`), JSON.stringify(character)).toBe(false);
        }
      }
    }
  });
});
