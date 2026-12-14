/**
 * The reference syntax a model writes in place of a number: `{{call:path}}`, plain text that any
 * model can emit while streaming. `call` is the number the service gave a tool result of this
 * question; `path` the dotted path of the value inside the result's `data`, in its row form (a
 * table's row by its position from 0, or by a handle the row holds, then the column). One
 * permitted derivation may join a second path of the same call (`-` difference, `+` sum, `/` share
 * of a count in its total), and forms follow after bars (`|0`, `|hm`, `|date`).
 *
 *   reference = "{{" call ":" path [op path] *("|" form) "}}"
 *   call      = "0" / [1-9] [0-9]
 *   path      = segment *("." segment)
 *   segment   = field / position / handle
 *   field     = [a-z] *[A-Za-z0-9]          (at most 40 characters)
 *   position  = "0" / [1-9] *3[0-9]
 *   handle    = [TSLPOJ] [1-9] *3[0-9]
 *   op        = "-" / "+" / "/"
 *   form      = "0" / "1" / "2" / "hm" / "date" / "day" / "month" / "time" / "end" / "rel" / "limit" / "cmp" / "gen" / "acc"
 *
 * Nothing else is a reference: no spaces, no other characters, at most `REFERENCE_MAX` characters
 * from the first brace to the last. Text between the delimiters that breaks the grammar is a
 * malformed reference, never prose.
 */

export const OPEN = "{{";
export const CLOSE = "}}";
/** Longest reference, delimiters included; an opening without a close within it is malformed. */
export const REFERENCE_MAX = 160;
export const SEGMENTS_MAX = 8;

export const FORMS = [
  "0",
  "1",
  "2",
  "hm",
  "date",
  "day",
  "month",
  "time",
  "end",
  "rel",
  "limit",
  "cmp",
  "gen",
  "acc",
] as const;
export type Form = (typeof FORMS)[number];
export const DECIMAL_FORMS = ["0", "1", "2"] as const;
export const SHAPE_FORMS = [
  "hm",
  "date",
  "day",
  "month",
  "time",
  "end",
  "rel",
  "limit",
  "cmp",
] as const;
export const CASE_FORMS = ["gen", "acc"] as const;

export const OPERATORS = { "-": "difference", "+": "sum", "/": "share_of_counts" } as const;
export type Operator = keyof typeof OPERATORS;

const FIELD = /^[a-z][A-Za-z0-9]{0,39}$/;
const POSITION = /^(?:0|[1-9][0-9]{0,3})$/;
export const HANDLE = /^[TSLPOJ][1-9][0-9]{0,3}$/;
const CALL = /^(?:0|[1-9][0-9]?)$/;

export interface ReferenceSyntax {
  readonly call: number;
  readonly path: readonly string[];
  readonly operator: Operator | null;
  readonly other: readonly string[] | null;
  readonly forms: readonly Form[];
}

export type ParseResult =
  | { readonly ok: true; readonly reference: ReferenceSyntax }
  | { readonly ok: false; readonly detail: string };

function pathOf(text: string): readonly string[] | string {
  const segments = text.split(".");
  if (segments.length > SEGMENTS_MAX) return `a path has at most ${SEGMENTS_MAX} parts`;
  for (const segment of segments) {
    if (!(FIELD.test(segment) || POSITION.test(segment) || HANDLE.test(segment))) {
      return `path part ${JSON.stringify(segment)} is not a field, a row number or a handle`;
    }
  }
  if (!FIELD.test(segments[0] ?? "")) return "a path starts with a field name";
  return segments;
}

function formsOf(parts: readonly string[]): readonly Form[] | string {
  const forms: Form[] = [];
  for (const part of parts) {
    if (!(FORMS as readonly string[]).includes(part)) return `unknown form ${JSON.stringify(part)}`;
    if (forms.includes(part as Form)) return `form ${part} given twice`;
    forms.push(part as Form);
  }
  if (forms.filter((form) => (DECIMAL_FORMS as readonly string[]).includes(form)).length > 1) {
    return "at most one number of decimals";
  }
  if (forms.filter((form) => (SHAPE_FORMS as readonly string[]).includes(form)).length > 1) {
    return "at most one of hm, date, day, month, time, end, rel, limit and cmp";
  }
  if (forms.filter((form) => (CASE_FORMS as readonly string[]).includes(form)).length > 1) {
    return "at most one of gen and acc";
  }
  return forms;
}

/** The parts of the text between `{{` and `}}`, or why it is no reference. */
export function parseReference(inner: string): ParseResult {
  const colon = inner.indexOf(":");
  if (colon < 0) return { ok: false, detail: "no colon after the call number" };
  const call = inner.slice(0, colon);
  if (!CALL.test(call)) return { ok: false, detail: "the call is a number from 0 to 99" };
  const [body = "", ...formParts] = inner.slice(colon + 1).split("|");
  const operatorAt = body.search(/[-+/]/);
  const operator = operatorAt < 0 ? null : (body[operatorAt] as Operator);
  const first = pathOf(operatorAt < 0 ? body : body.slice(0, operatorAt));
  if (typeof first === "string") return { ok: false, detail: first };
  let other: readonly string[] | null = null;
  if (operator !== null) {
    const second = pathOf(body.slice(operatorAt + 1));
    if (typeof second === "string") return { ok: false, detail: second };
    other = second;
  }
  const forms = formsOf(formParts);
  if (typeof forms === "string") return { ok: false, detail: forms };
  return { ok: true, reference: { call: Number(call), path: first, operator, other, forms } };
}

/** The reference written back in the syntax, as a model writes it. */
export function formatReference(reference: ReferenceSyntax): string {
  const second =
    reference.operator === null ? "" : `${reference.operator}${reference.other?.join(".")}`;
  const forms = reference.forms.map((form) => `|${form}`).join("");
  return `${OPEN}${reference.call}:${reference.path.join(".")}${second}${forms}${CLOSE}`;
}

/** A place in a text where the syntax occurs: a whole reference, or an opening that never closes. */
export interface Occurrence {
  readonly start: number;
  readonly end: number;
  readonly inner: string | null;
}

/**
 * Every occurrence of the syntax in a finished text, left to right: `{{` up to the first `}}`
 * within `REFERENCE_MAX` characters, or, without one, the opening alone (`inner` null).
 */
export function occurrences(text: string): Occurrence[] {
  const found: Occurrence[] = [];
  let from = 0;
  for (;;) {
    const start = text.indexOf(OPEN, from);
    if (start < 0) return found;
    const close = text.indexOf(CLOSE, start + OPEN.length);
    if (close >= 0 && close + CLOSE.length - start <= REFERENCE_MAX) {
      found.push({
        start,
        end: close + CLOSE.length,
        inner: text.slice(start + OPEN.length, close),
      });
      from = close + CLOSE.length;
    } else {
      found.push({ start, end: start + OPEN.length, inner: null });
      from = start + OPEN.length;
    }
  }
}

/**
 * Where the unsettled tail of a text being streamed starts: the first opening whose close may
 * still arrive within `REFERENCE_MAX`, or a final `{` that may become one. Text before it reads
 * the same whatever follows.
 */
export function openTail(text: string): number {
  for (const occurrence of occurrences(text)) {
    if (occurrence.inner === null && text.length - occurrence.start < REFERENCE_MAX) {
      return occurrence.start;
    }
  }
  return text.endsWith("{") ? text.length - 1 : text.length;
}
