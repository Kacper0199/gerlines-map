import { dayOfInstant, type Language, UNIT_SYMBOLS, UNIT_WORDS } from "./render.ts";

/**
 * The words right around a reference that code checks (docs/assistant.md section 14.4, decision
 * D-098). Two rules decide without judging meaning and refuse the draft: a time on another day
 * without its date, and a unit word written right after a reference. The rules that judge whether
 * words are true run in shadow: they are reported beside the answer and never refuse.
 */
export const WORDING_RULES = {
  time_without_date:
    "a time on another day than the result's day, shown with |time, without a |date or |day of the same value in the answer",
  unit_after_reference:
    "a unit word (minutes, Prozent, minut, %, km and the like, from the renderer's own unit list) right after a reference, which already carries its unit",
  exactly_rounded:
    "exactly, genau, dokładnie and their like right before a value shown with fewer decimals than it has",
  comparison_exact:
    "more than, über, ponad, less than, unter, poniżej and their like right before a plain count, share or delay that is not itself a bound",
} as const;
export type WordingRule = keyof typeof WORDING_RULES;

/** The rules that refuse a draft; every other rule is a shadow finding. */
export const REFUSING_RULES: ReadonlySet<WordingRule> = new Set([
  "time_without_date",
  "unit_after_reference",
]);

export interface Wording {
  readonly rule: WordingRule;
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** What a guard needs to know of a rendered reference. */
export interface Guarded {
  readonly status: "value" | "missing" | "failed";
  readonly call: number | null;
  readonly path: string | null;
  readonly form: string;
  readonly measure: string | null;
  readonly value: number | string | null;
  readonly derivation: string | null;
  readonly field: string | null;
  readonly rounded: boolean;
  readonly dataDay: string | null;
  readonly start: number;
  readonly end: number;
}

const EXACT: Readonly<Record<Language, readonly string[]>> = {
  en: ["exactly", "precisely", "exact"],
  de: ["genau", "exakt", "präzise", "glatt"],
  pl: ["dokładnie", "równo", "akurat", "ściśle"],
};

const COMPARISON: Readonly<Record<Language, readonly string[]>> = {
  en: [
    "more than",
    "over",
    "above",
    "at least",
    "less than",
    "fewer than",
    "under",
    "below",
    "at most",
    "nearly",
    "almost",
    "up to",
    "exceeding",
    "beyond",
  ],
  de: [
    "mehr als",
    "über",
    "weniger als",
    "unter",
    "mindestens",
    "höchstens",
    "fast",
    "knapp",
    "beinahe",
    "bis zu",
    "unterhalb",
    "oberhalb",
  ],
  pl: [
    "ponad",
    "powyżej",
    "więcej niż",
    "mniej niż",
    "poniżej",
    "co najmniej",
    "najwyżej",
    "prawie",
    "niemal",
    "blisko",
    "przeszło",
  ],
};

/** Fields that are a bound themselves: a histogram's edges, an upper quantile, a maximum, a threshold. */
const BOUND_FIELD =
  /^(?:fromMinutes|toMinutes|upper\w*|max\w*|min\w*|\w*Limit|staleAfterSeconds|transferBufferMinutes)$/;

function before(answer: string, start: number, words: readonly string[]): number | null {
  const from = Math.max(0, start - 24);
  const head = answer.slice(from, start).toLowerCase();
  for (const word of words) {
    const at = head.lastIndexOf(word);
    if (
      at >= 0 &&
      /^\s*$/.test(head.slice(at + word.length)) &&
      (at === 0 || /[^\p{L}]/u.test(head[at - 1] ?? " "))
    ) {
      return from + at;
    }
  }
  return null;
}

function timeWithoutDate(reference: Guarded, all: readonly Guarded[]): boolean {
  if (reference.measure !== "instant" || !/(?:^|\|)time(?:\||$)/.test(reference.form)) return false;
  if (typeof reference.value !== "string" || reference.dataDay === null) return false;
  if (dayOfInstant(reference.value) === reference.dataDay) return false;
  return !all.some(
    (other) =>
      other.call === reference.call &&
      other.path === reference.path &&
      /(?:^|\|)(?:date|day)(?:\||$)/.test(other.form),
  );
}

function plainBoundable(reference: Guarded): boolean {
  return (
    reference.status === "value" &&
    reference.derivation === null &&
    reference.form === "value" &&
    ["count", "percent", "minutes"].includes(reference.measure ?? "") &&
    !BOUND_FIELD.test(reference.field ?? "")
  );
}

const UNIT_AFTER = /^[ \t\u00a0]*(%|per cent|\p{L}+(?:\/\p{L}+)?)(?![\p{L}\p{N}-])/u;

/** The unit word a model wrote right after a reference, or null. */
function unitAfter(answer: string, end: number): { start: number; end: number } | null {
  const match = UNIT_AFTER.exec(answer.slice(end, end + 24));
  const word = match?.[1];
  if (!match || !word) return null;
  const known = UNIT_SYMBOLS.has(word) || UNIT_WORDS.has(word.toLowerCase()) || word === "per cent";
  if (!known) return null;
  const start = end + match[0].length - word.length;
  return { start, end: start + word.length };
}

/** Every wording finding around the references of a rendered answer; `REFUSING_RULES` tells which refuse. */
export function wordingFindings(
  answer: string,
  references: readonly Guarded[],
  language: Language,
): Wording[] {
  const found: Wording[] = [];
  for (const reference of references) {
    if (reference.status === "failed") continue;
    const text = answer.slice(reference.start, reference.end);
    if (timeWithoutDate(reference, references)) {
      found.push({ rule: "time_without_date", start: reference.start, end: reference.end, text });
    }
    const unit = unitAfter(answer, reference.end);
    if (unit !== null) {
      found.push({
        rule: "unit_after_reference",
        start: reference.start,
        end: unit.end,
        text: answer.slice(reference.start, unit.end),
      });
    }
    const exact = reference.rounded ? before(answer, reference.start, EXACT[language]) : null;
    if (exact !== null) {
      found.push({
        rule: "exactly_rounded",
        start: exact,
        end: reference.end,
        text: answer.slice(exact, reference.end),
      });
    }
    const bound = plainBoundable(reference)
      ? before(answer, reference.start, COMPARISON[language])
      : null;
    if (bound !== null) {
      found.push({
        rule: "comparison_exact",
        start: bound,
        end: reference.end,
        text: answer.slice(bound, reference.end),
      });
    }
  }
  return found;
}
