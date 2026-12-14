import {
  allowedFor,
  type Bound,
  bindSubjects,
  respectively,
  type SubjectMention,
  subjectMentions,
} from "./binding.ts";
import { roundHalfAway, sameAt } from "./builder.ts";
import { DERIVATIONS, type DeriveInput, derive } from "./derive.ts";
import type { Fact } from "./facts.ts";
import { describeReading, extractMentions, type Mention, type Reading } from "./mentions.ts";
import { findFolded, fold, type Language, type Span, sentences } from "./text.ts";

/**
 * The rules by which a number of an answer traces to a value of the tool results. Each is written
 * down in docs/assistant.md section 8 and tested with a passing and a failing answer per language.
 */
export const RULES = {
  same: "the same value in the same unit",
  rounded: "fewer decimals than the result, rounded half away from zero",
  seconds_to_minutes: "seconds of the result stated in minutes, rounded half away from zero",
  minutes_to_hours: "minutes of the result stated in hours, rounded half away from zero",
  minutes_to_seconds: "minutes of the result stated in seconds",
  milliseconds_to_seconds: "milliseconds of the result stated in seconds",
  duration: "hours and minutes together equal the minutes of the result",
  range_bound: "a bound of a delay band, written as a range",
  berlin_time: "a time of day equal to the instant in Berlin time, to the minute",
  utc_time: "a time marked UTC equal to the instant in UTC",
  hour_of_day: "the start or end of an hour of the statistics",
  date: "a date equal to a date of the results or to an instant's date in Berlin",
  year: "the year of a date of the results",
  complement: "100 minus a percentage of the results",
  share_of_parts: "a percentage of two numbers stated in the same sentence, each traced",
  comparison: "a bound (more than, under) within a quarter of a value of the results",
  approximate_count: "a count rounded to fewer digits after a word such as about, etwa, około",
  platform: "a platform of the results",
  ident: "a train number, line or station number of the results",
  echo: "a train or line number, date or time the question itself names",
  signed_delay: "a signed number (+5) read as minutes of delay",
  time_words: "a time of day in words whose window holds the instant in Berlin time",
  fraction:
    "a share written as a fraction within 5 percentage points of a percentage of the results",
  quarter_hour:
    "a duration in quarter hours equal to the minutes of the results rounded to the nearest quarter hour",
  ...DERIVATIONS,
} as const;

export type RuleId = keyof typeof RULES;

export type MentionStatus =
  | {
      readonly status: "traced";
      readonly rule: RuleId;
      readonly path: string;
      readonly reading: string;
    }
  | { readonly status: "allowed"; readonly reason: string }
  | {
      readonly status: "untraced";
      readonly readings: readonly string[];
      readonly subject: string | null;
    };

export interface CheckedMention {
  readonly surface: string;
  readonly start: number;
  readonly end: number;
  readonly result: MentionStatus;
}

export interface NumberCheck {
  readonly ok: boolean;
  readonly mentions: readonly CheckedMention[];
  readonly untraced: readonly CheckedMention[];
}

export interface CheckInput {
  readonly answer: string;
  readonly language: Language;
  readonly facts: readonly Fact[];
  /** Third-party names of the results (stations, operators, lines) and licence ids. */
  readonly names: readonly string[];
}

const EPSILON = 1e-9;

export { roundHalfAway };

function wall(instant: string): { date: string; hour: number; minute: number; second: number } {
  return {
    date: instant.slice(0, 10),
    hour: Number(instant.slice(11, 13)),
    minute: Number(instant.slice(14, 16)),
    second: Number(instant.slice(17, 19)),
  };
}

function utcWall(instant: string): { hour: number; minute: number; second: number } {
  const date = new Date(Date.parse(instant));
  return { hour: date.getUTCHours(), minute: date.getUTCMinutes(), second: date.getUTCSeconds() };
}

function clockMatches(
  reading: { hour: number; minute: number },
  clock: { hour: number; minute: number; second: number },
): boolean {
  const asked = (reading.hour % 24) * 60 + reading.minute;
  const truncated = clock.hour * 60 + clock.minute;
  const rounded = (truncated + (clock.second >= 30 ? 1 : 0)) % (24 * 60);
  return asked === truncated || asked === rounded;
}

function dateMatches(
  reading: { year: number | null; month: number | null; day: number | null },
  value: string,
): boolean {
  const [year = "*", month = "*", day = "*"] = value.split("-");
  if (reading.year !== null && year !== "*" && Number(year) !== reading.year) return false;
  if (reading.month !== null && month !== "*" && Number(month) !== reading.month) return false;
  if (reading.day !== null && day !== "*" && Number(day) !== reading.day) return false;
  if (reading.day !== null && day === "*" && month !== "*") return false;
  return true;
}

function inWindow(reading: { from: number; to: number }, minute: number): boolean {
  return reading.from <= reading.to
    ? minute >= reading.from && minute <= reading.to
    : minute >= reading.from || minute <= reading.to;
}

type Quantity = Extract<Reading, { kind: "quantity" }>;

function comparisonHolds(bound: "gt" | "lt", stated: number, exact: number): boolean {
  const magnitude = Math.abs(exact);
  const holds = bound === "gt" ? magnitude > stated : magnitude < stated;
  return holds && Math.abs(magnitude - stated) <= 0.25 * Math.max(magnitude, stated);
}

type Compare = (converted: number, rule: RuleId) => RuleId | null;

/** A stated value at its precision: decimals, or a step for halves in words. */
function atPrecision(reading: Quantity, converted: number): boolean {
  if (reading.step === undefined) return sameAt(reading.value, reading.decimals, converted);
  const stepped = Math.round(Math.abs(converted) / reading.step + EPSILON) * reading.step;
  return Math.abs(stepped - reading.value) < 1e-6;
}

function comparer(reading: Quantity): Compare {
  return (converted, rule) => {
    if (Math.abs(Math.abs(converted) - reading.value) < 1e-6)
      return rule === "rounded" ? "same" : rule;
    if (reading.bound !== null) {
      return comparisonHolds(reading.bound, reading.value, converted) ? "comparison" : null;
    }
    return atPrecision(reading, converted) ? rule : null;
  };
}

function approximateCount(stated: number, exact: number): RuleId | null {
  const magnitude = Math.abs(exact);
  if (magnitude < 100) return null;
  for (let step = 10; step < magnitude; step *= 10) {
    if (Math.round(magnitude / step) * step === stated) return "approximate_count";
  }
  return null;
}

type UnitRule = (reading: Quantity, fact: Fact, exact: number, compare: Compare) => RuleId | null;

const UNIT_RULES: Readonly<Record<Quantity["unit"], UnitRule>> = {
  minutes: (reading, fact, exact, compare) => {
    if (fact.kind === "minutes") return compare(exact, reading.signed ? "signed_delay" : "rounded");
    if (fact.kind === "seconds") return compare(exact / 60, "seconds_to_minutes");
    return fact.kind === "bound" && reading.range ? compare(exact, "range_bound") : null;
  },
  hours: (reading, fact, exact, compare) => {
    if (fact.kind === "minutes" && (reading.decimals <= 1 || reading.bound !== null)) {
      return compare(exact / 60, "minutes_to_hours");
    }
    return fact.kind === "seconds" ? compare(exact / 3600, "minutes_to_hours") : null;
  },
  seconds: (_reading, fact, exact, compare) => {
    if (fact.kind === "seconds") return compare(exact, "rounded");
    if (fact.kind === "milliseconds") return compare(exact / 1000, "milliseconds_to_seconds");
    return fact.kind === "minutes" ? compare(exact * 60, "minutes_to_seconds") : null;
  },
  percent: (_reading, fact, exact, compare) =>
    fact.kind === "percent" ? compare(exact, "rounded") : null,
  kmh: (_reading, fact, exact, compare) => (fact.kind === "kmh" ? compare(exact, "rounded") : null),
  none: (reading, fact, exact, compare) => {
    if (fact.kind !== "count") return null;
    if (reading.bound !== null) return compare(exact, "comparison");
    if (reading.value === Math.abs(exact)) return "same";
    return reading.approx ? approximateCount(reading.value, exact) : null;
  },
};

/** Where a number stands: whether its clause states the opposite of punctuality (late, verspätet). */
export interface TraceContext {
  readonly complement: boolean;
}

const NO_CONTEXT: TraceContext = { complement: false };

/** A punctuality share of the results (punctual6Percent), the only kind with a complement. */
function punctualityShare(fact: Fact): boolean {
  return fact.kind === "percent" && /punctual\d+Percent$/.test(fact.path);
}

function quantityRule(reading: Quantity, fact: Fact, context: TraceContext): RuleId | null {
  if (typeof fact.value !== "number") return null;
  const compare = comparer(reading);
  const direct = UNIT_RULES[reading.unit](reading, fact, fact.value, compare);
  if (direct !== null || reading.unit !== "percent" || !context.complement) return direct;
  return punctualityShare(fact) ? compare(100 - fact.value, "complement") : null;
}

const LATE = {
  en: ["late", "delayed", "delay"],
  de: ["verspat", "zu spat", "unpunktlich"],
  pl: ["spozni", "opozni", "niepunktual"],
} as const;
const PUNCTUAL = {
  en: ["punctual", "on time"],
  de: ["punktlich", "planmassig"],
  pl: ["punktual", "o czasie", "zgodnie z rozkladem"],
} as const;

function labelled(clause: string, words: readonly string[]): boolean {
  const text = ` ${fold(clause).replace(/[^\p{L}\d]+/gu, " ")}`;
  return words.some((word) => text.includes(` ${word}`));
}

/** A complement (10.4 % late for 89.6 % punctual) needs a clause that says late and not punctual. */
export function complementContext(clause: string, language: Language): TraceContext {
  return { complement: labelled(clause, LATE[language]) && !labelled(clause, PUNCTUAL[language]) };
}

function folded(value: string): string {
  return fold(value).replace(/[\s-]/g, "");
}

function fromQuestion(fact: Fact, rule: RuleId): RuleId {
  return fact.path.startsWith("question") ? "echo" : rule;
}

type KindRule<K extends Reading["kind"]> = (
  reading: Extract<Reading, { kind: K }>,
  fact: Fact,
) => RuleId | null;

const durationRule: KindRule<"duration"> = (reading, fact) => {
  if (typeof fact.value !== "number") return null;
  if (fact.kind === "minutes") return Math.abs(fact.value) === reading.minutes ? "duration" : null;
  if (fact.kind === "seconds")
    return Math.abs(fact.value) / 60 === reading.minutes ? "duration" : null;
  return null;
};

function instantRule(reading: Extract<Reading, { kind: "time" }>, instant: string): RuleId | null {
  if (reading.utc) return clockMatches(reading, utcWall(instant)) ? "utc_time" : null;
  return clockMatches(reading, wall(instant)) ? "berlin_time" : null;
}

function hourRule(reading: Extract<Reading, { kind: "time" }>, hour: number): RuleId | null {
  const startOrEnd = reading.hour === hour || reading.hour === hour + 1;
  return reading.minute === 0 && !reading.utc && startOrEnd ? "hour_of_day" : null;
}

const timeRule: KindRule<"time"> = (reading, fact) => {
  if (fact.kind === "instant" && typeof fact.value === "string")
    return instantRule(reading, fact.value);
  if (typeof fact.value !== "number") return null;
  if (fact.kind === "hour") return hourRule(reading, fact.value);
  if (fact.kind !== "clock") return null;
  return (reading.hour % 24) * 60 + reading.minute === fact.value ? "echo" : null;
};

const dateRule: KindRule<"date"> = (reading, fact) => {
  if (typeof fact.value !== "string") return null;
  if (fact.kind === "instant") return dateMatches(reading, wall(fact.value).date) ? "date" : null;
  if (fact.kind === "month" && reading.day !== null) return null;
  if (fact.kind !== "date" && fact.kind !== "month") return null;
  return dateMatches(reading, fact.value) ? fromQuestion(fact, "date") : null;
};

const DATED = new Set(["instant", "date", "month"]);

const yearRule: KindRule<"year"> = (reading, fact) => {
  if (!DATED.has(fact.kind) || typeof fact.value !== "string") return null;
  return fact.value.startsWith(String(reading.value)) ? fromQuestion(fact, "year") : null;
};

const platformRule: KindRule<"platform"> = (reading, fact) =>
  fact.kind === "platform" && typeof fact.value === "string" && folded(fact.value) === reading.value
    ? "platform"
    : null;

const identRule: KindRule<"ident"> = (reading, fact) => {
  if (fact.kind !== "ident") return null;
  const value = folded(String(fact.value));
  const joined = `${reading.token ?? ""}${reading.digits}`.toLowerCase();
  const matches =
    value === joined || value === reading.digits || value === String(Number(reading.digits));
  return matches ? fromQuestion(fact, "ident") : null;
};

const windowRule: KindRule<"window"> = (reading, fact) => {
  if (fact.kind === "instant" && typeof fact.value === "string") {
    const clock = wall(fact.value);
    return inWindow(reading, clock.hour * 60 + clock.minute) ? "time_words" : null;
  }
  if (fact.kind === "clock" && typeof fact.value === "number") {
    return inWindow(reading, fact.value) ? "echo" : null;
  }
  return null;
};

function shareOf(reading: Extract<Reading, { kind: "share" }>, value: number): RuleId | null {
  if (reading.bound !== null) {
    return comparisonHolds(reading.bound, reading.value, value) ? "comparison" : null;
  }
  return Math.abs(reading.value - value) <= 5 + EPSILON ? "fraction" : null;
}

function shareRule(
  reading: Extract<Reading, { kind: "share" }>,
  fact: Fact,
  context: TraceContext,
): RuleId | null {
  if (fact.kind !== "percent" || typeof fact.value !== "number") return null;
  const direct = shareOf(reading, fact.value);
  if (direct !== null || !context.complement || !punctualityShare(fact)) return direct;
  return shareOf(reading, 100 - fact.value) === null ? null : "complement";
}

/** A bound in quarter hours holds when it is true and within the stated duration (niecały kwadrans). */
const quartersRule: KindRule<"quarters"> = (reading, fact) => {
  if (fact.kind !== "minutes" || typeof fact.value !== "number") return null;
  const minutes = Math.abs(fact.value);
  if (reading.bound === "gt")
    return minutes > reading.minutes && minutes - reading.minutes <= reading.minutes
      ? "comparison"
      : null;
  if (reading.bound === "lt") return minutes < reading.minutes ? "comparison" : null;
  return Math.round(minutes / 15 + EPSILON) * 15 === reading.minutes ? "quarter_hour" : null;
};

function readingRule(
  reading: Reading,
  fact: Fact,
  context: TraceContext = NO_CONTEXT,
): RuleId | null {
  switch (reading.kind) {
    case "quantity":
      return quantityRule(reading, fact, context);
    case "duration":
      return durationRule(reading, fact);
    case "time":
      return timeRule(reading, fact);
    case "window":
      return windowRule(reading, fact);
    case "date":
      return dateRule(reading, fact);
    case "year":
      return yearRule(reading, fact);
    case "platform":
      return platformRule(reading, fact);
    case "ident":
      return identRule(reading, fact);
    case "share":
      return shareRule(reading, fact, context);
    case "quarters":
      return quartersRule(reading, fact);
    case "unread":
      return null;
  }
}

const CLAUSE_BREAK =
  /(?:[,;:]\s|\s[–—]\s|\s\(|\)|\s(?:and|but|while|whereas|than|und|aber|sowie|während|wahrend|als|i|a|oraz|ale|zaś|zas|niż|niz)\s)/giu;

/** The clause of a sentence a mention stands in: cut at commas, colons, semicolons and joining words. */
function clauseOf(
  answer: string,
  sentence: Span,
  at: number,
  protectedSpans: readonly Span[],
): Span {
  let start = sentence.start;
  let end = sentence.end;
  const text = answer.slice(sentence.start, sentence.end);
  for (const match of text.matchAll(CLAUSE_BREAK)) {
    const from = sentence.start + (match.index ?? 0);
    const to = from + match[0].length;
    if (protectedSpans.some((span) => from < span.end && to > span.start)) continue;
    if (to <= at && to > start) start = to;
    if (from >= at && from < end) end = from;
  }
  return { start, end };
}

/** The clause after `clause` in its sentence, when it holds no number that is not an identifier. */
function nextClause(
  answer: string,
  sentence: Span,
  clause: Span,
  protectedSpans: readonly Span[],
  mentions: readonly Mention[],
): Span | null {
  for (let at = clause.end + 1; at < Math.min(sentence.end, clause.end + 12); at += 1) {
    const next = clauseOf(answer, sentence, at, protectedSpans);
    if (next.start <= clause.end) continue;
    const numbered = mentions.some(
      (mention) =>
        mention.start >= next.start &&
        mention.end <= next.end &&
        mention.exemption === null &&
        mention.readings.some((reading) => reading.kind !== "ident"),
    );
    return numbered ? null : next;
  }
  return null;
}

function trace(
  mention: Mention,
  facts: readonly Fact[],
  bound: readonly Bound[],
  context: TraceContext,
): MentionStatus | null {
  for (const reading of mention.readings) {
    for (const fact of facts) {
      if (!allowedFor(fact, bound)) continue;
      const rule = readingRule(reading, fact, context);
      if (rule !== null && (!fact.prose || rule === "same"))
        return { status: "traced", rule, path: fact.path, reading: describeReading(reading) };
    }
  }
  return null;
}

interface FirstPass {
  readonly mention: Mention;
  readonly status: MentionStatus;
  readonly derive: DeriveInput | null;
}

function derivedStatus(item: FirstPass): MentionStatus | null {
  const found = item.derive ? derive(item.derive) : null;
  if (!found) return null;
  const reading = item.mention.readings[0];
  return {
    status: "traced",
    rule: found.rule,
    path: found.path,
    reading: reading ? describeReading(reading) : item.mention.surface,
  };
}

function shareOfParts(
  mention: Mention,
  sentence: Span,
  traced: readonly { mention: Mention; status: MentionStatus }[],
): MentionStatus | null {
  const percent = mention.readings.find(
    (reading): reading is Quantity =>
      reading.kind === "quantity" && reading.unit === "percent" && reading.bound === null,
  );
  if (!percent) return null;
  const parts = traced
    .filter(
      (item) =>
        item.status.status === "traced" &&
        item.mention.start >= sentence.start &&
        item.mention.end <= sentence.end &&
        item.status.rule === "same",
    )
    .flatMap((item) =>
      item.mention.readings
        .filter(
          (reading): reading is Quantity => reading.kind === "quantity" && reading.unit === "none",
        )
        .map((reading) => ({ value: reading.value, path: (item.status as { path: string }).path })),
    );
  for (const part of parts) {
    for (const whole of parts) {
      if (whole.value <= 0 || part.value > whole.value || part === whole) continue;
      if (sameAt(percent.value, percent.decimals, (part.value / whole.value) * 100)) {
        return {
          status: "traced",
          rule: "share_of_parts",
          path: `${part.path} / ${whole.path}`,
          reading: describeReading(percent),
        };
      }
    }
  }
  return null;
}

const DATED_KINDS = new Set(["instant", "date", "month"]);

/**
 * A date the question names without a year (27 October) is a date of the results' year: an answer
 * that echoes it with another year (27 October 2025 for a result of 2026) fails.
 */
function withResultYears(facts: readonly Fact[]): readonly Fact[] {
  const years = new Set(
    facts
      .filter((fact) => DATED_KINDS.has(fact.kind) && !fact.path.startsWith("question"))
      .map((fact) => String(fact.value).slice(0, 4))
      .filter((year) => /^\d{4}$/.test(year)),
  );
  if (years.size === 0) return facts;
  return facts.flatMap((fact) =>
    fact.path.startsWith("question") && fact.kind === "date" && String(fact.value).startsWith("*-")
      ? [...years].map((year) => ({ ...fact, value: `${year}${String(fact.value).slice(1)}` }))
      : [fact],
  );
}

const EXEMPTION_TEXT = {
  list_position: "a position in a list",
  ordinal: "an ordinal",
  masked: "part of a name, a licence or a link",
} as const;

/** Name spans of the answer that the checker reads as names: those with a lower-case letter. */
export function nameSpans(answer: string, names: readonly string[]): Span[] {
  const spans: Span[] = [];
  const candidates = [...new Set(names)].filter(
    (name) => /\p{Ll}/u.test(name) || /\d\.\d/.test(name),
  );
  candidates.sort((a, b) => b.length - a.length);
  for (const name of candidates) {
    for (const variant of new Set([name, name.replace(/-/g, " ")])) {
      for (const span of findFolded(answer, variant)) {
        if (spans.some((other) => span.start < other.end && span.end > other.start)) continue;
        spans.push(span);
      }
    }
  }
  return spans;
}

/**
 * The number checker (validator V1): every number of the answer must trace to a value of this
 * turn's tool results by one of the stated rules, bound to the train, station or operator its
 * sentence names, or be exempt (a list position, an ordinal, part of a name).
 */
export function checkNumbers(input: CheckInput): NumberCheck {
  const facts = withResultYears(input.facts);
  const masks = nameSpans(input.answer, input.names);
  const mentions = extractMentions(input.answer, input.language, masks);
  const spans = sentences(input.answer);
  const subjects = subjectMentions(input.answer, mentions, facts, masks, input.language);
  const sentenceIndex = (mention: Mention): number =>
    spans.findIndex((span) => mention.start >= span.start && mention.start < span.end);
  const sentenceOf = (mention: Mention): Span =>
    spans[sentenceIndex(mention)] ?? { start: 0, end: input.answer.length };
  const paired = new Map<Mention, SubjectMention>();
  for (const sentence of spans) {
    for (const [mention, subject] of respectively(input.answer, sentence, mentions, subjects)) {
      paired.set(mention, subject);
    }
  }
  const protectedSpans = [...masks, ...subjects, ...mentions];
  const first = mentions.map((mention): FirstPass => {
    if (mention.exemption !== null) {
      return {
        mention,
        status: { status: "allowed", reason: EXEMPTION_TEXT[mention.exemption] } as MentionStatus,
        derive: null,
      };
    }
    const sentence = sentenceOf(mention);
    const previous = spans[sentenceIndex(mention) - 1] ?? null;
    const clause = clauseOf(input.answer, sentence, mention.start, protectedSpans);
    const pair = paired.get(mention);
    const following = nextClause(input.answer, sentence, clause, protectedSpans, mentions);
    const scoped = bindSubjects({ mention, sentence, previous, clause, following }, subjects);
    const bound: Bound[] = pair
      ? [
          { ...pair, weak: false },
          ...scoped.filter((item) => item.subject.kind !== pair.subject.kind),
        ]
      : scoped;
    const context = complementContext(input.answer.slice(clause.start, clause.end), input.language);
    const status = trace(mention, facts, bound, context);
    const folded = (from: number, to: number): string =>
      fold(input.answer.slice(from, to)).replace(/[^\p{L}\d]+/gu, " ");
    return {
      mention,
      derive: {
        mention,
        facts,
        bound,
        clause: folded(clause.start, clause.end),
        before: folded(Math.max(sentence.start, mention.start - 40), mention.start),
        after: folded(mention.end, Math.min(sentence.end, mention.end + 20)),
        language: input.language,
      },
      status:
        status ??
        ({
          status: "untraced",
          readings: mention.readings.map(describeReading),
          subject:
            bound.length > 0
              ? bound.map((item) => `${item.subject.kind} ${item.subject.label}`).join(", ")
              : null,
        } as MentionStatus),
    };
  });
  const checked: CheckedMention[] = first.map((item) => {
    let status = item.status;
    if (status.status === "untraced")
      status =
        shareOfParts(item.mention, sentenceOf(item.mention), first) ??
        derivedStatus(item) ??
        status;
    return {
      surface: item.mention.surface,
      start: item.mention.start,
      end: item.mention.end,
      result: status,
    };
  });
  const untraced = checked.filter((item) => item.result.status === "untraced");
  return { ok: untraced.length === 0, mentions: checked, untraced };
}
