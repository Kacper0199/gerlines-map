import { type BareNumber, bareNumbers, type Span } from "./bare.ts";
import type { DerivationId } from "./derivations.ts";
import { REFUSING_RULES, type Wording, type WordingRule, wordingFindings } from "./guards.ts";
import type { Measure } from "./measures.ts";
import { type Names, nameMatcher, namesOf, QUESTION_MAX, questionIdentifiers } from "./names.ts";
import { FAILED_TEXT, type Language, MISSING_TEXT, renderValue } from "./render.ts";
import {
  type Failure,
  type Resolution,
  type ResolveContext,
  resolveReference,
  type TurnCall,
} from "./resolve.ts";
import { type Occurrence, type Operator, occurrences, parseReference } from "./syntax.ts";

/** Longest draft grounded: a longer one is refused at this length (`draft_too_long`). */
export const DRAFT_MAX = 8000;
/** Most references in a draft; any after them is refused as `too_many_references`. */
export const REFERENCES_MAX = 120;

export interface GroundingContext extends ResolveContext {
  readonly language: Language;
  /** Names from the id ledger beside those of the results (a train the viewer has open), and fixed strings of the footer. */
  readonly names?: readonly string[];
  /**
   * Results of earlier questions of the conversation: their names stay in the id ledger and pass
   * as names, their values never resolve.
   */
  readonly ledgerCalls?: readonly TurnCall[];
  /** The user's question, read up to `QUESTION_MAX` characters: train and line numbers it names after a category or a train word pass as names. */
  readonly question?: string;
}

/** A reference of the draft as the answer shows it, for the service, the log and the golden set. */
export interface RenderedReference {
  readonly status: "value" | "missing" | "failed";
  /** The reference as the model wrote it. */
  readonly source: string;
  readonly call: number | null;
  readonly tool: string | null;
  /** The value's path in the result's row form (`data.stops.2.arrival.predicted`), rows by position. */
  readonly path: string | null;
  /** The second path of a derivation. */
  readonly other: string | null;
  readonly operator: Operator | null;
  readonly derivation: DerivationId | null;
  /** The forms as written, joined by a bar, or `value`. */
  readonly form: string;
  readonly measure: Measure | null;
  readonly value: number | string | null;
  /** The field the value sits in. */
  readonly field: string | null;
  /** Fewer decimals shown than the value has. */
  readonly rounded: boolean;
  /** The Berlin day the result is about. */
  readonly dataDay: string | null;
  readonly reason: Failure | null;
  readonly detail: string | null;
  readonly text: string;
  /** Where the rendered text stands in the answer. */
  readonly start: number;
  readonly end: number;
  /** Where the reference stood in the draft. */
  readonly draftStart: number;
  readonly draftEnd: number;
}

export type Refusal =
  | {
      readonly kind: "reference";
      readonly reason: Failure;
      readonly detail: string;
      readonly source: string;
      readonly start: number;
      readonly end: number;
    }
  | ({ readonly kind: "bare_number" } & BareNumber)
  | {
      readonly kind: "wording";
      readonly rule: WordingRule;
      readonly text: string;
      readonly start: number;
      readonly end: number;
    }
  | {
      readonly kind: "limit";
      readonly reason: "draft_too_long";
      readonly start: number;
      readonly end: number;
    };

export interface Grounded {
  /** The answer with every reference rendered and no reference syntax left. */
  readonly answer: string;
  readonly references: readonly RenderedReference[];
  readonly refusals: readonly Refusal[];
  /**
   * Shadow findings (decision D-098): words around a reference that a rule judges untrue, such as
   * more than before the exact value. They never refuse; the service logs them and the golden set
   * grades them.
   */
  readonly shadow: readonly Wording[];
  /** Whether the draft may be sent: no refusal. A missing value is no refusal, the service words it. */
  readonly ok: boolean;
}

/** What a context gives every pass over a draft: its names, worked out once, and the references resolved so far. */
export interface Prepared {
  readonly context: GroundingContext;
  readonly names: Names;
  /** Names with a brace, whose text must never be read as a reference. */
  readonly guarded: readonly string[];
  readonly resolved: Map<string, Resolution>;
}

export function prepare(context: GroundingContext): Prepared {
  const names = namesOf(
    [...context.calls, ...(context.ledgerCalls ?? [])],
    [
      ...(context.names ?? []),
      ...questionIdentifiers((context.question ?? "").slice(0, QUESTION_MAX)),
    ],
  );
  return {
    context,
    names,
    guarded: names.spans.filter((name) => /[{}]/.test(name)),
    resolved: new Map(),
  };
}

const BRACES: Readonly<Record<string, string>> = { "{": "(", "}": ")" };

/** Where the guarded names stand in the draft. */
function guardedSpans(draft: string, guarded: readonly string[]): Span[] {
  return guarded.flatMap((name) =>
    [...draft.matchAll(nameMatcher(name))].map((match) => ({
      start: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
    })),
  );
}

/** The draft with every brace inside a guarded name turned into a parenthesis, at the same offsets. */
export function guardNames(draft: string, guarded: readonly string[]): string {
  if (guarded.length === 0) return draft;
  const units = draft.split("");
  for (const span of guardedSpans(draft, guarded)) {
    for (let index = span.start; index < span.end; index += 1) {
      const unit = units[index] as string;
      units[index] = BRACES[unit] ?? unit;
    }
  }
  return units.join("");
}

function guardedNames(prepared: Prepared): Names {
  if (prepared.guarded.length === 0) return prepared.names;
  const extra = prepared.guarded.map((name) =>
    name.replace(/[{}]/g, (brace) => BRACES[brace] ?? brace),
  );
  return {
    ...prepared.names,
    spans: [...prepared.names.spans, ...extra].sort((a, b) => b.length - a.length),
  };
}

function formOf(forms: readonly string[]): string {
  return forms.length === 0 ? "value" : forms.join("|");
}

const NOTHING = {
  call: null,
  tool: null,
  path: null,
  other: null,
  operator: null,
  derivation: null,
  measure: null,
  value: null,
  field: null,
  rounded: false,
  dataDay: null,
  reason: null,
  detail: null,
} as const;

interface Placed {
  readonly source: string;
  readonly start: number;
  readonly draftStart: number;
  readonly draftEnd: number;
}

function failedReference(
  placed: Placed,
  reason: Failure,
  detail: string,
  call: number | null,
  form: string,
): RenderedReference {
  return {
    ...NOTHING,
    ...placed,
    status: "failed",
    call,
    form,
    reason,
    detail,
    text: FAILED_TEXT,
    end: placed.start + FAILED_TEXT.length,
  };
}

/** One occurrence of the syntax, rendered: a value, the missing state or a failure. */
function renderOccurrence(
  occurrence: Occurrence,
  placed: Placed,
  prepared: Prepared,
  over: boolean,
): RenderedReference {
  const { context } = prepared;
  const parsed = occurrence.inner === null ? null : parseReference(occurrence.inner);
  if (parsed === null || !parsed.ok) {
    const detail = parsed === null ? "an opening without a close" : parsed.detail;
    return failedReference(placed, "malformed", detail, null, "value");
  }
  const form = formOf(parsed.reference.forms);
  if (over) {
    return failedReference(
      placed,
      "too_many_references",
      `at most ${REFERENCES_MAX} references`,
      parsed.reference.call,
      form,
    );
  }
  let resolution = prepared.resolved.get(placed.source);
  if (resolution === undefined) {
    resolution = resolveReference(parsed.reference, context);
    prepared.resolved.set(placed.source, resolution);
  }
  if (resolution.status === "failed") {
    return failedReference(
      placed,
      resolution.reason,
      resolution.detail,
      parsed.reference.call,
      form,
    );
  }
  const text =
    resolution.status === "missing"
      ? MISSING_TEXT[context.language]
      : renderValue(resolution, context.language);
  return {
    ...NOTHING,
    ...placed,
    status: resolution.status,
    call: resolution.call,
    tool: resolution.tool,
    path: resolution.path,
    other: resolution.other,
    operator: resolution.operator,
    derivation: resolution.derivation,
    form,
    measure: resolution.measure,
    field: resolution.field,
    value: resolution.status === "value" ? resolution.value : null,
    rounded: resolution.status === "value" ? resolution.rounded : false,
    dataDay: resolution.status === "value" ? resolution.dataDay : null,
    text,
    end: placed.start + text.length,
  };
}

function refusalOf(reference: RenderedReference): Refusal | null {
  if (reference.status !== "failed" || reference.reason === null) return null;
  return {
    kind: "reference",
    reason: reference.reason,
    detail: reference.detail ?? "",
    source: reference.source,
    start: reference.start,
    end: reference.end,
  };
}

/** A guarded name that overlaps a well-formed reference of the model: the name would silence it. */
function nameOverlaps(
  draft: string,
  prepared: Prepared,
  answerAt: (offset: number) => number,
): Refusal[] {
  if (prepared.guarded.length === 0) return [];
  const names = guardedSpans(draft, prepared.guarded);
  return occurrences(draft)
    .filter((occurrence) => occurrence.inner !== null && parseReference(occurrence.inner).ok)
    .filter((occurrence) =>
      names.some((name) => occurrence.start < name.end && occurrence.end > name.start),
    )
    .map((occurrence) => ({
      kind: "reference" as const,
      reason: "name_overlap" as const,
      detail: "a third-party name holds the text of this reference",
      source: draft.slice(occurrence.start, occurrence.end),
      start: answerAt(occurrence.start),
      end: answerAt(occurrence.end),
    }));
}

/** Renders a whole draft: every reference resolved and rendered, then the bare numbers and the wording refused. */
export function groundPrepared(input: string, prepared: Prepared): Grounded {
  const { context } = prepared;
  const draft = input.length > DRAFT_MAX ? input.slice(0, DRAFT_MAX) : input;
  const text = guardNames(draft, prepared.guarded);
  const references: RenderedReference[] = [];
  let answer = "";
  let from = 0;
  for (const occurrence of occurrences(text)) {
    answer += text.slice(from, occurrence.start);
    from = occurrence.end;
    const placed: Placed = {
      source: text.slice(occurrence.start, occurrence.end),
      start: answer.length,
      draftStart: occurrence.start,
      draftEnd: occurrence.end,
    };
    const reference = renderOccurrence(
      occurrence,
      placed,
      prepared,
      references.length >= REFERENCES_MAX,
    );
    answer += reference.text;
    references.push(reference);
  }
  answer += text.slice(from);
  const answerAt = (offset: number) => {
    let shift = 0;
    for (const reference of references) {
      if (reference.draftEnd > offset) break;
      shift += reference.end - reference.start - (reference.draftEnd - reference.draftStart);
    }
    return offset + shift;
  };
  const spans: Span[] = references.map(({ start, end }) => ({ start, end }));
  const findings = wordingFindings(answer, references, context.language);
  const shadow = findings.filter((wording) => !REFUSING_RULES.has(wording.rule));
  const refusals: Refusal[] = [
    ...references.flatMap((reference) => refusalOf(reference) ?? []),
    ...nameOverlaps(draft, prepared, answerAt),
    ...bareNumbers(answer, spans, guardedNames(prepared), context.language).map(
      (bare): Refusal => ({ kind: "bare_number", ...bare }),
    ),
    ...findings
      .filter((wording) => REFUSING_RULES.has(wording.rule))
      .map((wording): Refusal => ({ kind: "wording", ...wording })),
    ...(input.length > DRAFT_MAX
      ? [
          {
            kind: "limit" as const,
            reason: "draft_too_long" as const,
            start: answer.length,
            end: answer.length,
          },
        ]
      : []),
  ];
  refusals.sort((a, b) => a.start - b.start);
  return { answer, references, refusals, shadow, ok: refusals.length === 0 };
}

/** Renders a whole draft against the calls of this question. */
export function ground(draft: string, context: GroundingContext): Grounded {
  return groundPrepared(draft, prepare(context));
}

/** The calls of a turn numbered in the order they were made, from `first`. */
export function numberCalls(
  calls: readonly { readonly tool: string; readonly result: unknown }[],
  first = 0,
): TurnCall[] {
  return calls.map((call, index) => ({
    number: first + index,
    tool: call.tool,
    result: call.result,
  }));
}
