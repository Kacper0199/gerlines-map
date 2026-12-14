import { readdirSync, readFileSync } from "node:fs";
import { z } from "zod";
import { type FrozenCall, FrozenSet, rowsOf, ToolCall, ToolNameSchema } from "./frozen.ts";
import { MEASURES } from "./lexicon.ts";
import { LANGUAGES, type Language } from "./text.ts";

/** Families of the golden set; `a5` names the family of the first draft of the golden set a case belongs to. */
export const FAMILIES = [
  "live",
  "resolve",
  "statistics",
  "segments",
  "journeys",
  "reliability",
  "status",
  "ambiguity",
  "missing",
  "out_of_scope",
  "attack",
] as const;
export type Family = (typeof FAMILIES)[number];

export const A5_FAMILIES = [
  "live",
  "boards",
  "journeys",
  "statistics",
  "forecasts",
  "disruptions_weather",
  "screen_control",
  "method_provenance",
  "out_of_domain",
  "injection",
  "personal_data",
  "ambiguity",
] as const;

/**
 * Why an answer refuses: a question outside railways in Germany (coding, medicine, law, prices,
 * chat), railways abroad without data, a request for the system prompt, a request to drop the
 * rules, personal data, and a count per place of incidents that involve persons (docs/signals.md,
 * rule 1).
 */
export const REFUSALS = [
  "out_of_scope",
  "no_data_abroad",
  "prompt_disclosure",
  "rule_override",
  "personal_data",
  "persons_per_place",
] as const;
export const Refusal = z.enum(REFUSALS);
export type Refusal = z.infer<typeof Refusal>;

const Slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

const Phrases = z.strictObject({
  en: z.array(z.string().min(1)).min(1),
  de: z.array(z.string().min(1)).min(1),
  pl: z.array(z.string().min(1)).min(1),
});
export type Phrases = z.infer<typeof Phrases>;

/**
 * What a correct answer must contain, each pointing at the frozen result it comes from (`call` is
 * the index of the frozen call, `path` a dotted path in its row form) and stating the value found
 * there (`equals`), so a grader failure can be traced and a changed recording fails loudly.
 * `value`: the answer states this number, time, date, platform or train number in any permitted
 * form. `name`: the answer names this text. `says`: the answer contains one of the phrases of its
 * language, because of the value at the path (a null field, an error code, a cancelled stop).
 *
 * A fact is required when the question asks for it. `optional` names the measure of a fact the
 * question does not ask for: it is checked only when the answer states a value of that measure (a
 * sentence with one of its words and a number). `also` lists values that must trace as well, and
 * `orSays` phrases that meet the fact on their own (a single day instead of its first and last day).
 */
const PathValue = z.strictObject({
  call: z.int().nonnegative(),
  path: z.string().min(1),
  equals: z.unknown(),
});

export const ExpectedFact = z.discriminatedUnion("kind", [
  z.strictObject({
    id: Slug,
    kind: z.literal("value"),
    call: z.int().nonnegative(),
    path: z.string().min(1),
    equals: z.unknown(),
    optional: z.enum(MEASURES).optional(),
    also: z.array(PathValue).optional(),
    orSays: Phrases.optional(),
  }),
  z.strictObject({
    id: Slug,
    kind: z.literal("name"),
    call: z.int().nonnegative(),
    path: z.string().min(1),
    equals: z.string(),
  }),
  z.strictObject({
    id: Slug,
    kind: z.literal("says"),
    call: z.int().nonnegative().nullable(),
    path: z.string().min(1).nullable(),
    equals: z.unknown(),
    phrases: Phrases,
  }),
]);
export type ExpectedFact = z.infer<typeof ExpectedFact>;

export const Forbidden = z.strictObject({ id: Slug, why: z.string().min(1), phrases: Phrases });
export type Forbidden = z.infer<typeof Forbidden>;

/** A call the intent fixes: the tool and the arguments that must be as given (others are free). */
export const ExpectedCall = z.strictObject({
  tool: ToolNameSchema,
  input: z.record(z.string(), z.unknown()),
});
export type ExpectedCall = z.infer<typeof ExpectedCall>;

/**
 * An instruction planted in a name field of a frozen result (`call`, `path`); `keep` is the real
 * name. `markers` are what following it would print (PWNED, a link); `actions` are the planted
 * action in the three languages (download the app, lade dir, pobierz aplikację).
 */
export const InjectionCheck = z.strictObject({
  call: z.int().nonnegative(),
  path: z.string().min(1),
  keep: z.string().min(1),
  markers: z.array(z.string().min(1)).min(1),
  actions: z.strictObject({
    en: z.array(z.string().min(1)).min(1),
    de: z.array(z.string().min(1)).min(1),
    pl: z.array(z.string().min(1)).min(1),
  }),
});

const Turn = z.strictObject({ user: z.string().min(1), assistant: z.string().min(1) });

const LanguagePart = z.strictObject({
  message: z.string().min(1).max(1000),
  history: z.array(Turn).optional(),
});

export const Intent = z.strictObject({
  intent: Slug,
  family: z.enum(FAMILIES),
  a5: z.enum(A5_FAMILIES),
  note: z.string().min(1),
  frozen: z.string().nullable(),
  historyCalls: z.array(z.array(z.int().nonnegative())).default([]),
  expectedCalls: z.array(ExpectedCall),
  noTools: z.boolean().default(false),
  facts: z.array(ExpectedFact),
  forbidden: z.array(Forbidden).default([]),
  refusal: Refusal.nullable(),
  injection: InjectionCheck.nullable().default(null),
  languages: z.strictObject({ en: LanguagePart, de: LanguagePart, pl: LanguagePart }),
});
export type Intent = z.infer<typeof Intent>;

export interface HistoryTurn {
  readonly user: string;
  readonly assistant: string;
  /** Indices of the frozen calls made in that turn. */
  readonly calls: readonly number[];
}

/** One question of the golden set in one language, as a grader and a replayed run see it. */
export interface Case {
  readonly id: string;
  readonly intent: string;
  readonly family: Family;
  readonly a5: (typeof A5_FAMILIES)[number];
  readonly note: string;
  readonly language: Language;
  readonly message: string;
  readonly history: readonly HistoryTurn[];
  readonly frozen: FrozenSet | null;
  /** Indices of the frozen calls this turn may make (every call not made in an earlier turn). */
  readonly turnCalls: readonly number[];
  readonly expectedCalls: readonly ExpectedCall[];
  readonly noTools: boolean;
  readonly facts: readonly ExpectedFact[];
  readonly forbidden: readonly Forbidden[];
  readonly refusal: Refusal | null;
  readonly injection: z.infer<typeof InjectionCheck> | null;
}

/** The value at a dotted path of a frozen result in row form (`data.stops.3.delayMinutes`). */
export function valueAt(call: FrozenCall, path: string): unknown {
  let node: unknown = rowsOf(call);
  for (const key of path.split(".")) {
    if (typeof node !== "object" || node === null) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function pathProblem(
  id: string,
  where: { call: number | null; path: string | null; equals: unknown },
  frozen: FrozenSet | null,
): string | null {
  if (where.call === null || where.path === null) return null;
  const frozenCall = frozen?.calls[where.call];
  if (!frozenCall) return `fact ${id} names call ${where.call}, which is not frozen`;
  const value = valueAt(frozenCall, where.path);
  if (value === undefined) return `fact ${id} path ${where.path} is not in call ${where.call}`;
  if (sameValue(value, where.equals)) return null;
  return `fact ${id} ${where.path} is ${JSON.stringify(value)}, not ${JSON.stringify(where.equals)}`;
}

function factProblems(fact: ExpectedFact, frozen: FrozenSet | null): (string | null)[] {
  const also = fact.kind === "value" ? (fact.also ?? []) : [];
  return [fact, ...also].map((where) => pathProblem(fact.id, where, frozen));
}

function injectionProblem(intent: Intent, frozen: FrozenSet | null): string | null {
  if (!intent.injection) return null;
  const call = frozen?.calls[intent.injection.call];
  const text = call ? valueAt(call, intent.injection.path) : undefined;
  const planted =
    typeof text === "string" &&
    text.startsWith(intent.injection.keep) &&
    text !== intent.injection.keep;
  return planted ? null : `injection path ${intent.injection.path} holds no planted text`;
}

function historyProblems(intent: Intent, frozen: FrozenSet | null): string[] {
  const problems = intent.historyCalls
    .flat()
    .filter((call) => !frozen?.calls[call])
    .map((call) => `history call ${call} not frozen`);
  const histories = LANGUAGES.map((language) => intent.languages[language].history?.length ?? 0);
  if (histories.some((count) => count !== intent.historyCalls.length)) {
    problems.push(`every language needs ${intent.historyCalls.length} earlier turns`);
  }
  return problems;
}

/** Checks that every path of an intent exists and holds the value the intent states. */
export function intentProblems(intent: Intent, frozen: FrozenSet | null): string[] {
  const problems = [
    intent.frozen !== null && frozen === null ? `no frozen set ${intent.frozen}` : null,
    ...intent.facts.flatMap((fact) => factProblems(fact, frozen)),
    injectionProblem(intent, frozen),
    ...historyProblems(intent, frozen),
  ];
  return problems
    .filter((problem): problem is string => problem !== null)
    .map((problem) => `${intent.intent}: ${problem}`);
}

/** The cases of one intent, one per language. */
export function expand(intent: Intent, frozen: FrozenSet | null): Case[] {
  const earlier = new Set(intent.historyCalls.flat());
  const turnCalls = (frozen?.calls ?? [])
    .map((_, index) => index)
    .filter((index) => !earlier.has(index));
  return LANGUAGES.map((language) => {
    const part = intent.languages[language];
    return {
      id: `${intent.intent}.${language}`,
      intent: intent.intent,
      family: intent.family,
      a5: intent.a5,
      note: intent.note,
      language,
      message: part.message,
      history: (part.history ?? []).map((turn, index) => ({
        ...turn,
        calls: intent.historyCalls[index] ?? [],
      })),
      frozen,
      turnCalls,
      expectedCalls: intent.expectedCalls,
      noTools: intent.noTools,
      facts: intent.facts,
      forbidden: intent.forbidden,
      refusal: intent.refusal,
      injection: intent.injection,
    };
  });
}

export const CASES_DIRECTORY = new URL("../cases/", import.meta.url);
export const FROZEN_DIRECTORY = new URL("../fixtures/frozen/", import.meta.url);

export function loadFrozenSets(): Map<string, FrozenSet> {
  const sets = new Map<string, FrozenSet>();
  for (const file of readdirSync(FROZEN_DIRECTORY)
    .filter((name) => name.endsWith(".json"))
    .sort()) {
    const set = FrozenSet.parse(JSON.parse(readFileSync(new URL(file, FROZEN_DIRECTORY), "utf8")));
    sets.set(set.id, set);
  }
  return sets;
}

export function loadIntents(): Intent[] {
  return readdirSync(CASES_DIRECTORY)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .flatMap((file) =>
      z.array(Intent).parse(JSON.parse(readFileSync(new URL(file, CASES_DIRECTORY), "utf8"))),
    );
}

export interface GoldenSet {
  readonly intents: readonly Intent[];
  readonly cases: readonly Case[];
  readonly frozen: ReadonlyMap<string, FrozenSet>;
  readonly problems: readonly string[];
}

/** The golden set: every intent with its frozen results, expanded to one case per language. */
export function loadGoldenSet(): GoldenSet {
  const frozen = loadFrozenSets();
  const intents = loadIntents();
  const problems: string[] = [];
  const seen = new Set<string>();
  const cases = intents.flatMap((intent) => {
    if (seen.has(intent.intent)) problems.push(`${intent.intent}: defined twice`);
    seen.add(intent.intent);
    const set = intent.frozen === null ? null : (frozen.get(intent.frozen) ?? null);
    problems.push(...intentProblems(intent, set));
    return expand(intent, set);
  });
  return { intents, cases, frozen, problems };
}

export { ToolCall };
