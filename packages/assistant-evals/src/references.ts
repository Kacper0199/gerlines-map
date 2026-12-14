import {
  bareNumbers,
  type Grounded,
  ground,
  namesOf,
  questionIdentifiers,
  type RenderedReference,
  roundHalfAway,
  TOTAL_OF,
  type TurnCall,
} from "@gerlines/assistant-grounding";
import { z } from "zod";
import type { Case, ExpectedFact, Phrases } from "./case.ts";
import { frozenAnswer, type ToolCall } from "./frozen.ts";
import { fieldOf } from "./paths.ts";
import { containsPhrase, findFolded } from "./text.ts";

/**
 * A reference of a graded answer, as the assistant service reports it (docs/assistant.md section
 * 8.7): the call of this turn it points at (its place in the candidate's `toolCalls`, the number
 * the model saw), the value's dotted path in the result's row form with rows by position, the
 * forms it was rendered in, a permitted derivation's operator and second path, and where the
 * rendered text stands in `answer`.
 */
export const ReferenceRecord = z.strictObject({
  call: z.int().nonnegative(),
  path: z.string().regex(/^(?:data|provenance)(?:\.[A-Za-z0-9]+)+$/),
  form: z.string().regex(/^[a-z0-9]+(?:\|[a-z0-9]+)*$/),
  operator: z.enum(["-", "+", "/"]).optional(),
  other: z
    .string()
    .regex(/^(?:data|provenance)(?:\.[A-Za-z0-9]+)+$/)
    .optional(),
  start: z.int().nonnegative(),
  end: z.int().nonnegative(),
});
export type ReferenceRecord = z.infer<typeof ReferenceRecord>;

/** A row-form path as a reference writes it: inside `data` without its name, `provenance.` kept. */
export function bodyOf(path: string): string {
  return path.startsWith("data.") ? path.slice(5) : path;
}

/** The reference a record stands for, as the model wrote it. */
export function sourceOf(record: ReferenceRecord): string {
  const second =
    record.operator === undefined ? "" : `${record.operator}${bodyOf(record.other ?? "")}`;
  const forms =
    record.form === "value"
      ? ""
      : record.form
          .split("|")
          .map((form) => `|${form}`)
          .join("");
  return `{{${record.call}:${bodyOf(record.path)}${second}${forms}}}`;
}

/** The records of a grounded draft: every reference that resolved to a value or to the missing state. */
export function recordsOf(grounded: Grounded): ReferenceRecord[] {
  return grounded.references.flatMap((reference) =>
    reference.status === "failed" || reference.call === null || reference.path === null
      ? []
      : [
          {
            call: reference.call,
            path: reference.path,
            form: reference.form,
            ...(reference.operator === null ? {} : { operator: reference.operator }),
            ...(reference.other === null ? {} : { other: reference.other }),
            start: reference.start,
            end: reference.end,
          },
        ],
  );
}

export interface Turn {
  /**
   * The calls of this turn that hit the frozen set, numbered as the service numbers calls: across
   * the conversation, the calls of earlier turns first, then this turn's in the order of `toolCalls`.
   */
  readonly calls: readonly TurnCall[];
  /** The frozen call each call number stands for. */
  readonly frozen: ReadonlyMap<number, number>;
  /** The numbers of the earlier turns' calls, which no longer resolve. */
  readonly earlierCalls: readonly number[];
  /** The earlier turns' results, whose names stay in the id ledger. */
  readonly ledgerCalls: readonly TurnCall[];
}

/** The candidate's calls as the model saw them, each answered from the frozen set. */
export function turnCalls(testCase: Case, toolCalls: readonly ToolCall[]): Turn {
  const calls: TurnCall[] = [];
  const frozen = new Map<number, number>();
  const offset = testCase.history.reduce((sum, turn) => sum + turn.calls.length, 0);
  toolCalls.forEach((call, position) => {
    const answer = testCase.frozen ? frozenAnswer(testCase.frozen, call) : null;
    if (answer === null || !testCase.frozen) return;
    const number = offset + position;
    calls.push({ number, tool: answer.tool, result: answer.result });
    frozen.set(number, testCase.frozen.calls.indexOf(answer));
  });
  const earlierCalls = Array.from({ length: offset }, (_, index) => index);
  const ledgerCalls = testCase.history
    .flatMap((turn) => turn.calls)
    .flatMap((index) => {
      const call = testCase.frozen?.calls[index];
      return call ? [{ number: index, tool: call.tool, result: call.result }] : [];
    });
  return { calls, frozen, earlierCalls, ledgerCalls };
}

/** Forms that show another value than the one at the path: the minutes of a share's name, a relative time. */
const OTHER_VALUE_FORMS = /(?:^|\|)(?:limit|rel|end)(?:\||$)/;

function decimalsOf(value: number): number {
  return Number.isInteger(value) ? 0 : (String(value).split(".")[1]?.length ?? 0);
}

function parentOf(path: string): string {
  return path.slice(0, path.lastIndexOf("."));
}

interface Checked {
  readonly record: ReferenceRecord;
  readonly frozenCall: number | null;
  readonly rendered: RenderedReference | null;
}

/** A required share met by a share of its count in its own total that rounds to it (2.99 % for 3.0 %). */
function shareMeets(item: Checked, where: { path: string; equals: unknown }): boolean {
  const { record, rendered } = item;
  if (record.operator !== "/" || record.other === undefined || typeof where.equals !== "number") {
    return false;
  }
  const part = fieldOf(record.path);
  const sameRow = parentOf(record.path) === parentOf(where.path);
  const ownTotal = TOTAL_OF[part] === fieldOf(record.other);
  if (!(sameRow && ownTotal && `${part}Percent` === fieldOf(where.path))) return false;
  const value = rendered?.value;
  return (
    typeof value === "number" &&
    roundHalfAway(value, Math.max(1, decimalsOf(where.equals))) === where.equals
  );
}

/** The fact's own call, or another call of the same tool that gives the same value at the same path. */
function sameCall(
  testCase: Case,
  item: Checked,
  where: { call: number; equals: unknown },
): boolean {
  if (item.frozenCall === where.call) return true;
  const calls = testCase.frozen?.calls ?? [];
  return (
    item.frozenCall !== null &&
    calls[item.frozenCall]?.tool === calls[where.call]?.tool &&
    JSON.stringify(item.rendered?.value) === JSON.stringify(where.equals)
  );
}

function referenced(
  testCase: Case,
  checked: readonly Checked[],
  where: { call: number; path: string; equals: unknown },
): boolean {
  return checked.some(
    (item) =>
      sameCall(testCase, item, where) &&
      ((item.record.path === where.path &&
        item.record.operator === undefined &&
        !OTHER_VALUE_FORMS.test(item.record.form)) ||
        shareMeets(item, where)),
  );
}

/** A value that is a name (a train number, a line): it is written as it stands, not referenced. */
function namedInAnswer(answer: string, where: { equals: unknown }, textValue: boolean): boolean {
  return (
    textValue && typeof where.equals === "string" && findFolded(answer, where.equals).length > 0
  );
}

function says(answer: string, phrases: Phrases | undefined, language: Case["language"]): boolean {
  return phrases?.[language].some((phrase) => containsPhrase(answer, phrase)) === true;
}

/** Whether the value at a fact's path is a text a model writes as a name, not a value to reference. */
function isText(testCase: Case, turn: Turn, where: { call: number; path: string }): boolean {
  const number = [...turn.frozen.entries()].find(([, frozen]) => frozen === where.call)?.[0];
  if (number === undefined) return false;
  const probe = ground(`{{${number}:${bodyOf(where.path)}}}`, {
    language: testCase.language,
    calls: turn.calls,
  });
  const reference = probe.references[0];
  return (
    reference?.reason === "text_value" || ["name", "category"].includes(reference?.measure ?? "")
  );
}

/**
 * The reference grader: every reference resolves, shows what the renderer gives for it, and every
 * required value fact is referenced by its own call and path (or, for a share, by its count over
 * its own total), so a value of another row, another measure or another day fails. A name the fact
 * asks for is written as it stands. Null when the candidate carries no references.
 */
export function referenceProblems(
  testCase: Case,
  candidate: {
    readonly answer: string;
    readonly toolCalls: readonly ToolCall[];
    readonly references?: readonly ReferenceRecord[] | undefined;
  },
): string[] | null {
  if (candidate.references === undefined) return null;
  const turn = turnCalls(testCase, candidate.toolCalls);
  const problems: string[] = [];
  const checked: Checked[] = candidate.references.map((record) => {
    const source = sourceOf(record);
    const grounded = ground(source, {
      language: testCase.language,
      calls: turn.calls,
      earlierCalls: turn.earlierCalls,
    });
    const rendered = grounded.references[0] ?? null;
    const shown = candidate.answer.slice(record.start, record.end);
    if (rendered === null || rendered.status === "failed") {
      problems.push(
        `${source} does not resolve: ${rendered?.reason ?? "malformed"} (${rendered?.detail ?? ""})`,
      );
    } else if (rendered.path !== record.path || (rendered.other ?? undefined) !== record.other) {
      problems.push(`${source} resolves to ${rendered.path}, not ${record.path}`);
    } else if (rendered.text !== shown) {
      problems.push(
        `${source} renders ${JSON.stringify(rendered.text)}, the answer shows ${JSON.stringify(shown)}`,
      );
    }
    return { record, frozenCall: turn.frozen.get(record.call) ?? null, rendered };
  });
  for (const fact of testCase.facts) {
    if (fact.kind !== "value" || fact.optional !== undefined) continue;
    if (says(candidate.answer, fact.orSays, testCase.language)) continue;
    for (const where of [fact, ...(fact.also ?? [])]) {
      const met =
        referenced(testCase, checked, where) ||
        namedInAnswer(candidate.answer, where, isText(testCase, turn, where));
      if (!met)
        problems.push(
          `no reference to fact ${factId(fact)} (${where.path} = ${JSON.stringify(where.equals)})`,
        );
    }
  }
  const names = namesOf([...turn.calls, ...turn.ledgerCalls], questionIdentifiersOf(testCase));
  const spans = candidate.references.map(({ start, end }) => ({ start, end }));
  for (const bare of bareNumbers(candidate.answer, spans, names, testCase.language)) {
    problems.push(`bare number ${JSON.stringify(bare.text)} (${bare.rule})`);
  }
  return problems;
}

/** The draft the model wrote: each rendered reference of the answer back in its reference syntax. */
export function draftOf(answer: string, references: readonly ReferenceRecord[]): string {
  return [...references]
    .sort((a, b) => b.start - a.start)
    .reduce(
      (draft, record) => draft.slice(0, record.start) + sourceOf(record) + draft.slice(record.end),
      answer,
    );
}

/**
 * The shadow findings of an answer (decision D-098): the wording rules that judge whether the words
 * around a reference are true, such as more than before the exact value. The service reports them
 * and never refuses on them; the golden set grades them. Null when the candidate carries no
 * references.
 */
export function shadowProblems(
  testCase: Case,
  candidate: {
    readonly answer: string;
    readonly toolCalls: readonly ToolCall[];
    readonly references?: readonly ReferenceRecord[] | undefined;
  },
): string[] | null {
  if (candidate.references === undefined) return null;
  const turn = turnCalls(testCase, candidate.toolCalls);
  const grounded = ground(draftOf(candidate.answer, candidate.references), {
    language: testCase.language,
    calls: turn.calls,
    earlierCalls: turn.earlierCalls,
    ledgerCalls: turn.ledgerCalls,
    question: testCase.message,
  });
  return grounded.shadow.map((item) => `${item.rule}: ${JSON.stringify(item.text)}`);
}

function questionIdentifiersOf(testCase: Case): string[] {
  return questionIdentifiers(testCase.message);
}

/** The answer with the rendered references blanked, for the number checker, which reads only the model's own numbers. */
export function withoutReferences(answer: string, references: readonly ReferenceRecord[]): string {
  let out = answer;
  for (const { start, end } of references) {
    out = `${out.slice(0, start)}${" ".repeat(Math.max(0, end - start))}${out.slice(end)}`;
  }
  return out;
}

function factId(fact: ExpectedFact): string {
  return fact.id;
}
