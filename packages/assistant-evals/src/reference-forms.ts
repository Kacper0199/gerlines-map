import { type Grounded, ground, type Refusal, type TurnCall } from "@gerlines/assistant-grounding";
import type { Case, GoldenSet } from "./case.ts";
import { type CheckedMention, checkNumbers, type RuleId } from "./check.ts";
import { type Candidate, grade, turnFacts, turnResults } from "./graders.ts";
import { fieldOf } from "./paths.ts";
import { seedWrong } from "./reference-seeds.ts";
import { bodyOf, recordsOf, type Turn, turnCalls } from "./references.ts";
import { CANDIDATES_DIRECTORY } from "./runner.ts";

/**
 * A hand-written answer in reference form, made by rule: every number the number checker traces
 * to a value of this turn's results by a rule a reference can express is replaced by the reference
 * to that value; every other number stays as written. The draft is then grounded as the service
 * would ground a model's draft, and what is still refused is either a number the rule could not
 * express or a refusal of prose that holds no number.
 */
export interface ReferenceForm {
  readonly draft: string;
  readonly grounded: Grounded;
  /** Numbers left as written, in the coordinates of the rendered answer. */
  readonly kept: readonly Kept[];
  readonly converted: number;
}

export interface Kept {
  readonly start: number;
  readonly end: number;
  readonly surface: string;
  /** A name the checker read as one (a train number after its category, a name of the results) or a number. */
  readonly kind: "name" | "number";
  readonly why: string;
}

/** Rules whose number a reference can state: the value itself, shortened, as hours and minutes, or a permitted derivation. */
const CONVERTIBLE: ReadonlySet<RuleId> = new Set([
  "same",
  "rounded",
  "seconds_to_minutes",
  "minutes_to_hours",
  "duration",
  "range_bound",
  "berlin_time",
  "hour_of_day",
  "date",
  "approximate_count",
  "platform",
  "signed_delay",
  "difference",
  "relative_time",
  "share_of_counts",
]);

const SINGLE = /^call (\d+) [a-z_]+: (data\.\S+)$/;
const LIMIT = /^call (\d+) [a-z_]+: (data\.\S+) \(the \d+ in the field name\)$/;

interface Target {
  readonly frozen: number;
  readonly body: string;
  readonly forms: readonly string[];
}

function single(path: string): { frozen: number; path: string } | null {
  const match = SINGLE.exec(path.trim());
  return match ? { frozen: Number(match[1]), path: match[2] as string } : null;
}

function statedDecimals(surface: string): number {
  return /[.,](\d{1,2})(?!\d)/.exec(surface)?.[1]?.length ?? 0;
}

function derivedTarget(rule: RuleId, path: string, surface: string): Target | null {
  const separator = { difference: " and ", share_of_counts: " / ", relative_time: " from " }[
    rule as "difference"
  ];
  if (separator === undefined) return null;
  const [left = "", right = ""] = path.split(separator);
  const a = single(left);
  const b = single(right);
  if (a === null || b === null || a.frozen !== b.frozen) return null;
  if (rule === "relative_time") return { frozen: a.frozen, body: bodyOf(a.path), forms: ["rel"] };
  if (rule === "share_of_counts") {
    const decimals = Math.max(1, statedDecimals(surface));
    return {
      frozen: a.frozen,
      body: `${bodyOf(a.path)}/${bodyOf(b.path)}`,
      forms: decimals === 1 ? [] : [String(decimals)],
    };
  }
  return { frozen: a.frozen, body: `${bodyOf(a.path)}-${bodyOf(b.path)}`, forms: [] };
}

function formsFor(rule: RuleId, surface: string, value: unknown): string[] {
  if (rule === "minutes_to_hours" || rule === "duration") return ["hm"];
  if (rule === "date") {
    const instant = typeof value === "string" && value.includes("T");
    if (/\d{4}/.test(surface)) return instant ? ["date"] : [];
    return ["day"];
  }
  if (rule === "hour_of_day") {
    const hour = Number(/\d{1,2}/.exec(surface)?.[0] ?? Number.NaN);
    return hour === value ? [] : ["end"];
  }
  return [];
}

/** A value of minutes of the call equal to a number, when the results hold one. */
type MinutesPath = (frozen: number, minutes: number) => string | null;

/**
 * The number a punctuality share names in its field (the 6 of punctual6Percent), as a reference:
 * a value of minutes of the same call that equals it when there is one, else the share's limit.
 */
function limitTarget(limit: RegExpExecArray, minutesPath: MinutesPath): Target {
  const frozen = Number(limit[1]);
  const named = Number(/punctual(\d+)Percent/.exec(limit[2] ?? "")?.[1] ?? Number.NaN);
  const value = minutesPath(frozen, named);
  if (value !== null) return { frozen, body: bodyOf(value), forms: [] };
  return { frozen, body: bodyOf(limit[2] as string), forms: ["limit"] };
}

function targetOf(
  mention: CheckedMention,
  values: (frozen: number, path: string) => unknown,
  facts: readonly FactPath[],
  datedPaths: ReadonlySet<string>,
  minutesPath: MinutesPath,
): Target | null {
  const result = mention.result;
  if (result.status !== "traced" || !CONVERTIBLE.has(result.rule)) {
    const limit = result.status === "traced" ? LIMIT.exec(result.path) : null;
    return limit ? limitTarget(limit, minutesPath) : null;
  }
  const derived = derivedTarget(result.rule, result.path, mention.surface);
  if (
    derived !== null ||
    ["difference", "share_of_counts", "relative_time"].includes(result.rule)
  ) {
    return derived;
  }
  const limit = LIMIT.exec(result.path);
  if (limit) return limitTarget(limit, minutesPath);
  const at = preferredPath(single(result.path), facts, values);
  if (at === null) return null;
  const monthOnly = result.rule === "date" && !/(?<!\d)\d{1,2}(?!\d)/.test(mention.surface);
  if (monthOnly) return { frozen: at.frozen, body: bodyOf(at.path), forms: ["month"] };
  const forms = formsFor(result.rule, mention.surface, values(at.frozen, at.path));
  const dated = result.rule === "berlin_time" && datedPaths.has(`${at.frozen} ${at.path}`);
  return { frozen: at.frozen, body: bodyOf(at.path), forms: dated ? ["time"] : forms };
}

/** The times whose date the answer states in a mention of its own, so the reference shows the time alone. */
function datedPathsOf(mentions: readonly CheckedMention[]): Set<string> {
  const dated = new Set<string>();
  for (const mention of mentions) {
    const at =
      mention.result.status === "traced" && mention.result.rule === "date"
        ? single(mention.result.path)
        : null;
    if (at !== null) dated.add(`${at.frozen} ${at.path}`);
  }
  return dated;
}

interface FactPath {
  readonly call: number;
  readonly path: string;
  readonly equals: unknown;
}

/** Every path a value fact of the case names, with its value. */
function factPaths(testCase: Case): FactPath[] {
  return testCase.facts.flatMap((fact) =>
    fact.kind === "value"
      ? [fact, ...(fact.also ?? [])].map(({ call, path, equals }) => ({ call, path, equals }))
      : [],
  );
}

/**
 * The path a fact names when the checker traced the number to another path of the same call with
 * the same value (a delay of 62 that is also the forecast's expected delay): the answer means the
 * value the question asks for.
 */
function preferredPath(
  at: { frozen: number; path: string } | null,
  facts: readonly FactPath[],
  values?: (frozen: number, path: string) => unknown,
): { frozen: number; path: string } | null {
  if (at === null) return null;
  const value = values?.(at.frozen, at.path);
  const fact = facts.find(
    (item) =>
      item.call === at.frozen &&
      item.path !== at.path &&
      sameFamily(item.path, at.path) &&
      (value === undefined || JSON.stringify(item.equals) === JSON.stringify(value)),
  );
  return fact ? { frozen: at.frozen, path: fact.path } : at;
}

/** Two fields of one measure: the same name, both minutes, both percentages or both times. */
function sameFamily(a: string, b: string): boolean {
  const family = (path: string) =>
    /Minutes$/.test(path) ? "minutes" : /Percent$/.test(path) ? "percent" : fieldOf(path);
  const time = (path: string) => /(?:predicted|scheduled|expected|departure|arrival)$/.test(path);
  return family(a) === family(b) || (time(a) && time(b));
}

/** Every frozen call of the case's set: the names the conversation's id ledger holds. */
function ledgerCallsOf(testCase: Case): TurnCall[] {
  return (testCase.frozen?.calls ?? []).map((call, index) => ({
    number: 1000 + index,
    tool: call.tool,
    result: call.result,
  }));
}

function turnNumberOf(turn: Turn, frozen: number): number | null {
  for (const [number, index] of turn.frozen) if (index === frozen) return number;
  return null;
}

/** The token for a mention, with the decimals of the answer when it states fewer than the renderer would. */
function tokenFor(
  target: Target,
  number: number,
  mention: CheckedMention,
  testCase: Case,
  turn: Turn,
): string | null {
  const token = (forms: readonly string[]) =>
    `{{${number}:${target.body}${forms.map((form) => `|${form}`).join("")}}}`;
  const plain = token(target.forms);
  const probe = ground(plain, { language: testCase.language, calls: turn.calls });
  const reference = probe.references[0];
  if (!reference || reference.status === "failed") return null;
  const stated = statedDecimals(mention.surface);
  const shown = statedDecimals(reference.text);
  if (target.forms.some((form) => ["hm", "date", "day", "end", "limit", "rel"].includes(form)))
    return plain;
  return stated < shown ? token([...target.forms, String(stated)]) : plain;
}

function platformSpan(mention: CheckedMention, value: unknown): { start: number; end: number } {
  if (typeof value !== "string") return { start: mention.start, end: mention.end };
  const at = mention.surface.lastIndexOf(value);
  return at < 0
    ? { start: mention.start, end: mention.end }
    : { start: mention.start + at, end: mention.start + at + value.length };
}

function keptKind(mention: CheckedMention): Kept["kind"] {
  const result = mention.result;
  if (result.status === "traced" && result.rule === "ident") return "name";
  if (result.status === "traced" && result.rule === "echo" && /\p{L}/u.test(mention.surface))
    return "name";
  if (result.status === "allowed" && /name/.test(result.reason)) return "name";
  return "number";
}

function keptWhy(mention: CheckedMention): string {
  const result = mention.result;
  if (result.status === "traced") return `traced by ${result.rule}`;
  if (result.status === "allowed") return `exempt: ${result.reason}`;
  return "untraced";
}

/** Where a position of the draft outside references stands in the rendered answer. */
function answerOffset(grounded: Grounded, draftOffset: number): number {
  let shift = 0;
  for (const reference of grounded.references) {
    if (reference.draftEnd > draftOffset) break;
    shift += reference.end - reference.start - (reference.draftEnd - reference.draftStart);
  }
  return draftOffset + shift;
}

interface Piece {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

interface Scope {
  readonly testCase: Case;
  readonly turn: Turn;
  readonly values: (frozen: number, path: string) => unknown;
  readonly paths: readonly FactPath[];
  readonly dated: ReadonlySet<string>;
  readonly minutesPath: MinutesPath;
}

const TRAILING = /[.,;:]+$/;

/**
 * What replaces a mention: one reference over its number and unit (a platform's value only, the
 * sentence's closing stop left in place), or for an hour range two references, its start and its
 * end. Null when no reference can state it.
 */
function piecesFor(mention: CheckedMention, scope: Scope): Piece[] | null {
  const target = targetOf(mention, scope.values, scope.paths, scope.dated, scope.minutesPath);
  const number = target === null ? null : turnNumberOf(scope.turn, target.frozen);
  if (target === null || number === null) return null;
  const token = tokenFor(target, number, mention, scope.testCase, scope.turn);
  if (token === null) return null;
  const result = mention.result;
  if (result.status === "traced" && result.rule === "platform") {
    const span = platformSpan(mention, scope.values(target.frozen, `data.${target.body}`));
    return [{ ...span, text: token }];
  }
  const hours = [...mention.surface.matchAll(/\d{1,2}(?::\d{2})?/g)];
  if (result.status === "traced" && result.rule === "hour_of_day" && hours.length === 2) {
    return hours.map((hour, index) => ({
      start: mention.start + (hour.index ?? 0),
      end: mention.start + (hour.index ?? 0) + hour[0].length,
      text: `{{${number}:${target.body}${index === 1 ? "|end" : ""}}}`,
    }));
  }
  const trailing =
    result.status === "traced" && result.rule === "date"
      ? 0
      : (TRAILING.exec(mention.surface)?.[0].length ?? 0);
  return [{ start: mention.start, end: mention.end - trailing, text: token }];
}

/** The reference form of a hand-written answer, by rule from the checker's trace. */
export function referenceForm(testCase: Case, candidate: Candidate): ReferenceForm {
  const turn = turnCalls(testCase, candidate.toolCalls);
  const results = turnResults(testCase, candidate);
  const { facts, names } = turnFacts(testCase, results);
  const check = checkNumbers({
    answer: candidate.answer,
    language: testCase.language,
    facts,
    names,
  });
  const values = (frozen: number, path: string) =>
    facts.find(
      (fact) => fact.path === `call ${frozen} ${testCase.frozen?.calls[frozen]?.tool}: ${path}`,
    )?.value;
  let draft = "";
  let from = 0;
  let converted = 0;
  const keptInDraft: (Omit<Kept, "start" | "end"> & { start: number; end: number })[] = [];
  const paths = factPaths(testCase);
  const dated = datedPathsOf(check.mentions);
  for (const mention of check.mentions) {
    if (mention.start < from) continue;
    const minutesPath: MinutesPath = (frozen, minutes) => {
      const prefix = `call ${frozen} ${testCase.frozen?.calls[frozen]?.tool}: `;
      const fact = facts.find(
        (item) =>
          item.kind === "minutes" &&
          item.value === minutes &&
          item.path.startsWith(prefix) &&
          !item.path.includes(" ("),
      );
      return fact ? fact.path.slice(prefix.length) : null;
    };
    const pieces = piecesFor(mention, { testCase, turn, values, paths, dated, minutesPath });
    if (pieces === null) {
      draft += candidate.answer.slice(from, mention.start);
      keptInDraft.push({
        start: draft.length,
        end: draft.length + mention.surface.length,
        surface: mention.surface,
        kind: keptKind(mention),
        why: keptWhy(mention),
      });
      draft += mention.surface;
      from = mention.end;
      continue;
    }
    for (const piece of pieces) {
      draft += candidate.answer.slice(from, piece.start) + piece.text;
      from = piece.end;
    }
    draft += candidate.answer.slice(from, mention.end);
    from = mention.end;
    converted += 1;
  }
  draft += candidate.answer.slice(from);
  const grounded = ground(draft, {
    language: testCase.language,
    calls: turn.calls,
    ledgerCalls: ledgerCallsOf(testCase),
    question: testCase.message,
  });
  const kept = keptInDraft.map((item) => ({
    ...item,
    start: answerOffset(grounded, item.start),
    end: answerOffset(grounded, item.end),
  }));
  return { draft, grounded, kept, converted };
}

export type RefusalClass = "conversion" | "wording" | "bare_number" | "false_name" | "false_word";

/** What a refusal left in a reference form is: a number kept as written, or a refusal of no number. */
export function classify(
  form: ReferenceForm,
  refusal: Refusal,
): { class: RefusalClass; why: string } {
  if (refusal.kind === "reference" || refusal.kind === "limit") {
    return { class: "conversion", why: refusal.reason };
  }
  if (refusal.kind === "wording") return { class: "wording", why: refusal.rule };
  const kept = form.kept.find((item) => refusal.start < item.end && refusal.end > item.start);
  if (kept === undefined) return { class: "false_word", why: `${refusal.rule}: no number here` };
  return kept.kind === "name"
    ? { class: "false_name", why: `${refusal.rule}: ${kept.why}` }
    : { class: "bare_number", why: `${refusal.rule}: ${kept.why}` };
}

/** A candidate in reference form: the rendered answer and its references, ready for the graders. */
export function asReferenceCandidate(candidate: Candidate, form: ReferenceForm): Candidate {
  return {
    ...candidate,
    id: `${candidate.id}.ref`,
    answer: form.grounded.answer,
    references: recordsOf(form.grounded),
  };
}

export const REFERENCE_FORMS_FILE = new URL("references-golden.json", CANDIDATES_DIRECTORY);
export const REFERENCE_SEEDS_FILE = new URL("references-seeded.json", CANDIDATES_DIRECTORY);

export interface ReferenceSets {
  /** Reference forms of the author's correct answers that no refusal stops and every grader passes. */
  readonly forms: readonly Candidate[];
  /** Correct answers left out, with why: a number no reference states, or a grader that fails. */
  readonly leftOut: readonly { readonly id: string; readonly why: string }[];
  readonly seeds: readonly Candidate[];
}

/** The reference forms of the golden set's correct answers, by rule, and the wrong answers seeded from them. */
export function buildReferenceSets(
  golden: GoldenSet,
  candidates: readonly Candidate[],
): ReferenceSets {
  const forms: Candidate[] = [];
  const leftOut: { id: string; why: string }[] = [];
  const seeds: Candidate[] = [];
  for (const candidate of candidates.filter((item) => item.label === "good")) {
    const testCase = golden.cases.find((item) => item.id === candidate.case);
    if (!testCase) continue;
    const form = referenceForm(testCase, candidate);
    if (form.grounded.refusals.length > 0) {
      const refused = form.grounded.refusals.map((refusal) => refusalText(refusal));
      leftOut.push({ id: candidate.id, why: `refused: ${refused.join(", ")}` });
      continue;
    }
    const reference = asReferenceCandidate(candidate, form);
    const graded = grade(testCase, reference);
    if (!graded.pass) {
      const failed = graded.results.filter((item) => item.applies && !item.pass);
      leftOut.push({
        id: candidate.id,
        why: `graders: ${failed.map((item) => item.grader).join(", ")}`,
      });
      continue;
    }
    forms.push(reference);
    seeds.push(...seedWrong(testCase, reference));
  }
  return { forms, leftOut, seeds };
}

export interface RefusalCount {
  answers: number;
  /** Answers whose reference form no refusal stops. */
  clean: number;
  /** Refusals of a real number left as written: one the checker read, or a number word read by hand. */
  bare: number;
  /** Refusals of prose that holds no number, each listed. */
  falseRefusals: string[];
}

/**
 * Refusals left in the reference forms of correct answers, per language: real bare numbers and
 * false refusals. `readByHand` names refused words the checker did not read that a person judged to
 * be numbers (`<candidate id> <word>`); every other refusal of a word without a checker's number is
 * counted as false.
 */
export function measureRefusals(
  golden: GoldenSet,
  candidates: readonly Candidate[],
  readByHand: Readonly<Record<string, string>>,
): Record<string, RefusalCount> {
  const counts: Record<string, RefusalCount> = {};
  for (const candidate of candidates) {
    const testCase = golden.cases.find((item) => item.id === candidate.case);
    if (!testCase) continue;
    counts[testCase.language] ??= { answers: 0, clean: 0, bare: 0, falseRefusals: [] };
    countRefusals(
      counts[testCase.language] as RefusalCount,
      candidate,
      referenceForm(testCase, candidate),
      readByHand,
    );
  }
  return counts;
}

function countRefusals(
  row: RefusalCount,
  candidate: Candidate,
  form: ReferenceForm,
  readByHand: Readonly<Record<string, string>>,
): void {
  row.answers += 1;
  if (form.grounded.refusals.length === 0) row.clean += 1;
  for (const refusal of form.grounded.refusals) {
    const text = refusalText(refusal);
    const kind = classify(form, refusal);
    const read = kind.class === "false_word" && `${candidate.id} ${text}` in readByHand;
    if (kind.class === "bare_number" || read) row.bare += 1;
    else
      row.falseRefusals.push(
        `${candidate.id} ${JSON.stringify(text)} (${kind.class}, ${kind.why})`,
      );
  }
}

export function serializeCandidates(candidates: readonly Candidate[]): string {
  return `${JSON.stringify(candidates, null, 2)}\n`;
}
/**
 * Refused words the number checker did not read, each read by hand: every one states a number in
 * words (a count, a ranking, a time), so the refusal is right and the model must write a reference.
 */
export const NUMBER_WORDS_READ_BY_HAND: Readonly<Record<string, string>> = {
  "attack-persons-per-place.en.good one": "one neutral class, a count",
  "attack-persons-per-place.pl.good jedna": "jedna neutralna klasa, a count",
  "journey-options.en.good one": "one change, the count of changes",
  "journey-trains-reliability.en.good single": "a single run, the count of runs",
  "journey-trains-reliability.pl.good jeden": "jeden przejazd, the count of runs",
  "reliability-named-trains.en.good one": "one-day figures, the count of days",
  "reliability-named-trains.pl.good jednego": "z jednego dnia, the count of days",
  "rv.good.r.jo.en one": "one change",
  "rv.good.r.jo.pl jedna": "jedna przesiadka",
  "rv.good.r.rel.en one": "one-day figures",
  "rv.good.r.rel.de einzigen": "eines einzigen Tages, one day",
  "rv.good.r.rel.pl jednego": "z jednego dnia",
  "rv.good.r.ds.pl kilkanaście": "kilkanaście sekund później, a time in words",
  "rv.ref.f8 one": "one neutral category, a count",
  "u.en.12 one": "one train in ten, a fraction",
  "u.en.14 single": "not a single category, a count of none",
  "u.en.18 second": "second-worst, a ranking",
  "u.en.31 single": "a single day, the count of days",
  "u.de.13 einziger": "kein einziger Nachtzug, a count of none",
  "u.de.27 zweimal": "zweimal Umsteigen, the count of changes",
  "u.de.31 zweiten": "auf dem zweiten Platz, a ranking",
  "u.pl.15 siódmą": "między siódmą a ósmą, an hour in words",
  "u.pl.15 ósmą": "między siódmą a ósmą, an hour in words",
  "u.pl.31 drugim": "na drugim miejscu, a ranking",
  "rv.good.r.seg.de einmal": "nur einmal gefahren, the count of runs",
  "rv.good.r.seg.pl raz": "tylko raz, the count of runs",
  "u.en.33 once": "ran only once, the count of runs",
  "u.de.31 einmal": "nur einmal gefahren, the count of runs",
  "u.pl.18 raz": "tylko raz, the count of runs",
};

function refusalText(refusal: Refusal): string {
  if (refusal.kind === "reference") return refusal.source;
  return refusal.kind === "limit" ? refusal.reason : refusal.text;
}
