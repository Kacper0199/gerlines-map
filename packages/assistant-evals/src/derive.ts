import {
  AS_OF_PATHS,
  DERIVATIONS,
  type DerivationId,
  RELATIVE_TIME_APPROX_TOLERANCE_MINUTES,
  RELATIVE_TIME_TOLERANCE_MINUTES,
  SHARE_OF_COUNTS_MIN_DECIMALS,
  TOTAL_OF,
} from "@gerlines/assistant-grounding";
import { allowedFor, type Bound } from "./binding.ts";
import { type Mention, type Reading, sameAt } from "./builder.ts";
import type { Fact, FactKind } from "./facts.ts";
import { fieldOf } from "./paths.ts";
import type { Language } from "./text.ts";

/**
 * The only derivations a number may be: each is written down in docs/assistant.md section 8.4 with
 * its tolerance. Anything else derived from the results fails. The definitions, the totals of each
 * count and the tolerances are those of `@gerlines/assistant-grounding`, whose renderer computes
 * the derivations a model asks for by reference.
 */
export { DERIVATIONS, type DerivationId, TOTAL_OF };

export interface Derived {
  readonly rule: DerivationId;
  readonly path: string;
}

type Quantity = Extract<Reading, { kind: "quantity" }>;

const COMPARISON_WORDS: Readonly<Record<Language, RegExp>> = {
  en: /\b(faster|slower|quicker|more|fewer|less|longer|shorter|earlier|later|made up|makes up|make up|gained|lost|recovered|difference|in total|altogether|together|combined|remaining|rest|so|minus|plus|than|apart)\b/,
  de: /\b(schneller|langsamer|mehr|weniger|langer|kurzer|fruher|spater|aufgeholt|gutgemacht|wettgemacht|verloren|unterschied|differenz|insgesamt|zusammen|ubrig|ubrigen|restlichen|also|als)\b/,
  pl: /\b(szybciej|szybsz\w*|wolniej|wolniejsz\w*|wiecej|mniej|dluzej|krocej|wczesniej|pozniej|nadrobil\w*|stracil\w*|roznic\w*|lacznie|razem|pozostal\w*|reszt\w*|wiec|czyli|niz)\b/,
};

const RELATIVE_BEFORE: Readonly<Record<Language, RegExp>> = {
  en: /\bin(?: [a-z]+){0,2}\s*$/,
  de: /\b(?:in|vor)(?: [a-z]+){0,2}\s*$/,
  pl: /\bza(?: [a-z]+){0,2}\s*$/,
};

const RELATIVE_AFTER: Readonly<Record<Language, RegExp>> = {
  en: /^\s*(?:[a-z]+ )?(?:ago|from now)\b/,
  de: /(?!)/,
  pl: /^\s*(?:[a-z]+ )?temu\b/,
};

const KIND_OF_UNIT: Partial<Record<Quantity["unit"], FactKind>> = {
  minutes: "minutes",
  seconds: "seconds",
  none: "count",
  kmh: "kmh",
};

const AS_OF = new RegExp(`: (${AS_OF_PATHS.map((path) => path.replace(/\./g, "\\.")).join("|")})$`);

function parentOf(path: string): string {
  return path.slice(0, path.lastIndexOf("."));
}

function callOf(path: string): string {
  return path.slice(0, path.indexOf(":"));
}

function plain(fact: Fact): boolean {
  return (
    typeof fact.value === "number" &&
    !fact.prose &&
    !fact.path.includes(" (") &&
    !fact.path.startsWith("question")
  );
}

function related(a: Fact, b: Fact): boolean {
  return (
    a !== b &&
    callOf(a.path) === callOf(b.path) &&
    (fieldOf(a.path) === fieldOf(b.path) || parentOf(a.path) === parentOf(b.path))
  );
}

export interface DeriveInput {
  readonly mention: Mention;
  readonly facts: readonly Fact[];
  readonly bound: readonly Bound[];
  /** The folded text of the number's clause, before the number and after it. */
  readonly clause: string;
  readonly before: string;
  readonly after: string;
  readonly language: Language;
}

function difference(reading: Quantity, input: DeriveInput): Derived | null {
  const kind = KIND_OF_UNIT[reading.unit];
  if (!kind || reading.bound !== null || reading.range) return null;
  if (!COMPARISON_WORDS[input.language].test(input.clause)) return null;
  const pool = input.facts.filter((fact) => fact.kind === kind && plain(fact));
  const states = (a: number, b: number): boolean =>
    [Math.abs(a - b), a + b].some(
      (value) => value !== 0 && sameAt(reading.value, reading.decimals, value),
    );
  for (const anchor of pool.filter((fact) => allowedFor(fact, input.bound))) {
    const other = pool.find(
      (fact) => related(anchor, fact) && states(anchor.value as number, fact.value as number),
    );
    if (other) return { rule: "difference", path: `${anchor.path} and ${other.path}` };
  }
  return null;
}

function minutesOf(reading: Reading): { minutes: number; approx: boolean } | null {
  if (reading.kind === "duration") return { minutes: reading.minutes, approx: false };
  if (reading.kind !== "quantity" || reading.bound !== null) return null;
  if (reading.unit === "minutes") return { minutes: reading.value, approx: reading.approx };
  if (reading.unit === "hours") return { minutes: reading.value * 60, approx: reading.approx };
  return null;
}

function relativeTime(reading: Reading, input: DeriveInput): Derived | null {
  const stated = minutesOf(reading);
  if (!stated) return null;
  const marked =
    RELATIVE_BEFORE[input.language].test(input.before) ||
    RELATIVE_AFTER[input.language].test(input.after);
  if (!marked) return null;
  const tolerance =
    stated.approx ||
    /\b(about|around|roughly|etwa|rund|gut|okolo|jakies|mniej wiecej)\b/.test(input.before)
      ? RELATIVE_TIME_APPROX_TOLERANCE_MINUTES
      : RELATIVE_TIME_TOLERANCE_MINUTES;
  const instants = input.facts.filter(
    (fact) => fact.kind === "instant" && typeof fact.value === "string",
  );
  const references = instants.filter((fact) => AS_OF.test(fact.path));
  for (const instant of instants.filter(
    (fact) => !AS_OF.test(fact.path) && allowedFor(fact, input.bound),
  )) {
    for (const reference of references.filter(
      (fact) => callOf(fact.path) === callOf(instant.path),
    )) {
      const delta =
        Math.abs(Date.parse(instant.value as string) - Date.parse(reference.value as string)) /
        60000;
      if (Math.abs(delta - stated.minutes) <= tolerance + 1e-9) {
        return { rule: "relative_time", path: `${instant.path} from ${reference.path}` };
      }
    }
  }
  return null;
}

function shareOfCounts(reading: Quantity, input: DeriveInput): Derived | null {
  if (
    reading.unit !== "percent" ||
    reading.bound !== null ||
    reading.decimals < SHARE_OF_COUNTS_MIN_DECIMALS
  )
    return null;
  const counts = input.facts.filter((fact) => fact.kind === "count" && plain(fact));
  const totals = counts.filter(
    (fact) => (fact.value as number) > 0 && allowedFor(fact, input.bound),
  );
  const partOf = (part: Fact, total: Fact): boolean =>
    parentOf(part.path) === parentOf(total.path) &&
    TOTAL_OF[fieldOf(part.path)] === fieldOf(total.path) &&
    (part.value as number) <= (total.value as number);
  for (const total of totals) {
    const part = counts.find(
      (fact) =>
        partOf(fact, total) &&
        sameAt(
          reading.value,
          reading.decimals,
          ((fact.value as number) / (total.value as number)) * 100,
        ),
    );
    if (part) return { rule: "share_of_counts", path: `${part.path} / ${total.path}` };
  }
  return null;
}

/** A number derived from the results by one of the permitted derivations, or null. */
export function derive(input: DeriveInput): Derived | null {
  for (const reading of input.mention.readings) {
    const found =
      relativeTime(reading, input) ??
      (reading.kind === "quantity"
        ? (shareOfCounts(reading, input) ?? difference(reading, input))
        : null);
    if (found) return found;
  }
  return null;
}
