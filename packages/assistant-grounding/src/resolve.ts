import { ALL_TOOLS, type ToolDefinition, type ToolResult } from "@gerlines/assistant-tools";
import { rowFormSegments } from "./column-paths.ts";
import {
  AS_OF_PATHS,
  type DerivationId,
  DIFFERENCE_MEASURES,
  SHARE_OF_COUNTS_MIN_DECIMALS,
  TOTAL_OF,
  wholeMinutesTruncated,
} from "./derivations.ts";
import {
  branchFor,
  childSchema,
  classifyLeaf,
  type Measure,
  rowSchemaOf,
  type SchemaNode,
} from "./measures.ts";
import { rowsOfCall } from "./names.ts";
import { dayOfInstant, type Shape, type UnitCase } from "./render.ts";
import { type Form, HANDLE, OPERATORS, type Operator, type ReferenceSyntax } from "./syntax.ts";

/** A tool result of this question as the model got it, with the number the service showed it under. */
export interface TurnCall {
  readonly number: number;
  readonly tool: string;
  /** The result in column form, exactly as the model read it. */
  readonly result: unknown;
}

export interface ResolveContext {
  /** The calls of this question; only these resolve. */
  readonly calls: readonly TurnCall[];
  /** Numbers of calls of earlier questions of the conversation, which no longer resolve. */
  readonly earlierCalls?: readonly number[];
}

/** Why a reference does not resolve, or why a draft is refused around one; each is a refusal. */
export const FAILURES = [
  "malformed",
  "unknown_call",
  "earlier_turn",
  "call_failed",
  "unknown_path",
  "ambiguous_row",
  "not_a_value",
  "text_value",
  "no_measure",
  "form_not_permitted",
  "derivation_not_permitted",
  "name_overlap",
  "too_many_references",
] as const;
export type Failure = (typeof FAILURES)[number];

interface Shared {
  readonly call: number;
  readonly tool: string;
  readonly path: string;
  readonly other: string | null;
  readonly operator: Operator | null;
  readonly derivation: DerivationId | null;
  readonly measure: Measure;
  /** The field the value sits in (`punctual6Percent`), for the wording rules around a reference. */
  readonly field: string;
}

/** A value ready to render, or the missing state, or a typed failure. */
export type Resolution =
  | (Shared & {
      readonly status: "value";
      readonly value: number | string;
      readonly decimals: number;
      /** Fewer decimals shown than the value has. */
      readonly rounded: boolean;
      readonly shape: Shape;
      readonly unitCase: UnitCase;
      readonly dataDay: string | null;
    })
  | (Shared & { readonly status: "missing" })
  | { readonly status: "failed"; readonly reason: Failure; readonly detail: string };

type Failed = Extract<Resolution, { status: "failed" }>;

function failed(reason: Failure, detail: string): Failed {
  return { status: "failed", reason, detail };
}

interface Leaf {
  readonly value: unknown;
  readonly node: SchemaNode | null;
  /** The canonical path in row form, `data.` or `provenance.` first, rows by position. */
  readonly path: readonly string[];
  readonly field: string;
}

const POSITION = /^[0-9]+$/;
const HANDLE_PATTERN = "^[TSLPOJ][1-9][0-9]{0,3}$";

/** The fields of a row that hold a handle, as the schema marks them by the handle pattern. */
function handleFields(node: SchemaNode | null, depth = 0): string[][] {
  if (node === null) return [];
  const properties = (node.properties ?? {}) as Record<string, SchemaNode>;
  return Object.entries(properties).flatMap(([key, child]) => {
    const branches = ((child.anyOf as SchemaNode[] | undefined) ?? [child]).filter(
      (branch) => branch.type !== "null",
    );
    if (branches.some((branch) => branch.pattern === HANDLE_PATTERN)) return [[key]];
    return depth < 1
      ? branches.flatMap((branch) =>
          handleFields(branch, depth + 1).map((inner) => [key, ...inner]),
        )
      : [];
  });
}

function holdsHandle(row: unknown, handle: string, fields: readonly string[][]): boolean {
  return fields.some((path) => {
    let value: unknown = row;
    for (const key of path)
      value =
        typeof value === "object" && value !== null
          ? (value as Record<string, unknown>)[key]
          : undefined;
    return value === handle;
  });
}

/**
 * The rows that hold the segment as a value of their own, such as a category's code: a model
 * names a row of the category table as `byCategory.hsr`, which says which row is meant better
 * than a position does. A path segment is a plain word, so only a code can match, never a name.
 */
function rowsWithCode(list: readonly unknown[], segment: string): number[] {
  return list.flatMap((row, index) =>
    typeof row === "object" &&
    row !== null &&
    !Array.isArray(row) &&
    Object.values(row).some((value) => value === segment)
      ? [index]
      : [],
  );
}

function rowIndex(
  list: readonly unknown[],
  segment: string,
  item: SchemaNode | null,
): number | Failed {
  if (POSITION.test(segment)) {
    const index = Number(segment);
    return index < list.length
      ? index
      : failed("unknown_path", `the list has ${list.length} rows, ${segment} is past its end`);
  }
  if (!HANDLE.test(segment)) {
    const coded = rowsWithCode(list, segment);
    if (coded.length === 1) return coded[0] as number;
    return coded.length === 0
      ? failed("unknown_path", `${segment} is a field, the value here is a list`)
      : failed("ambiguous_row", `${coded.length} rows of the list hold ${segment}`);
  }
  const matches = list.flatMap((row, index) =>
    holdsHandle(row, segment, handleFields(item ? branchFor(item, row) : null)) ? [index] : [],
  );
  if (matches.length === 1) return matches[0] as number;
  return matches.length === 0
    ? failed("unknown_path", `no row of the list holds the handle ${segment}`)
    : failed(
        "ambiguous_row",
        `${matches.length} rows of the list hold ${segment}; use the row number`,
      );
}

function stepUnderNull(at: Leaf, segment: string): Leaf | Failed {
  const inner = at.node ? branchFor(at.node, null) : null;
  const child = inner && !POSITION.test(segment) ? childSchema(inner, segment) : null;
  return child === null
    ? failed("unknown_path", `${at.path.join(".")} is null and has no ${segment}`)
    : { value: null, node: child, path: [...at.path, segment], field: segment };
}

function stepIntoList(at: Leaf, list: readonly unknown[], segment: string): Leaf | Failed {
  const branch = at.node ? branchFor(at.node, list) : null;
  const item = branch ? childSchema(branch, 0) : null;
  const index = rowIndex(list, segment, item);
  if (typeof index !== "number") return index;
  const node = branch ? childSchema(branch, index) : null;
  return { value: list[index], node, path: [...at.path, String(index)], field: at.field };
}

function stepInto(at: Leaf, segment: string): Leaf | Failed {
  const where = at.path.join(".");
  if (at.value === null) return stepUnderNull(at, segment);
  if (Array.isArray(at.value)) return stepIntoList(at, at.value, segment);
  const branch = at.node ? branchFor(at.node, at.value) : null;
  if (typeof at.value !== "object" || POSITION.test(segment) || HANDLE.test(segment)) {
    return failed("unknown_path", `${where} has no part ${segment}`);
  }
  const record = at.value as Record<string, unknown>;
  if (!Object.hasOwn(record, segment))
    return failed("unknown_path", `${where} has no field ${segment}`);
  const node = branch ? childSchema(branch, segment) : null;
  return { value: record[segment], node, path: [...at.path, segment], field: segment };
}

/** The data and provenance a path may start in: `data` unless it names `provenance` first. */
function walk(
  rows: ToolResult<unknown> & { ok: true },
  root: SchemaNode,
  segments: readonly string[],
): Leaf | Failed {
  const inProvenance = segments[0] === "provenance";
  const top = inProvenance ? "provenance" : "data";
  let at: Leaf = {
    value: inProvenance ? rows.provenance : rows.data,
    node: childSchema(root, top),
    path: [top],
    field: top,
  };
  for (const segment of inProvenance ? segments.slice(1) : segments) {
    const next = stepInto(at, segment);
    if ("status" in next) return next;
    at = next;
  }
  return at;
}

function declaredDecimals(node: SchemaNode, value: unknown): number {
  const declared = node["x-decimals"];
  if (typeof declared === "number") return declared;
  return typeof value === "number" ? decimalsOf(value) : 0;
}

function decimalsOf(value: number): number {
  return Number.isInteger(value) ? 0 : (String(value).split(".")[1]?.length ?? 0);
}

function valueAt(path: string, rows: ToolResult<unknown>): unknown {
  let node: unknown = rows;
  for (const key of path.split(".")) {
    if (typeof node !== "object" || node === null) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

/** The as-of time of a result, the first of data.asOf, provenance.dataTime and provenance.fetchedAt. */
export function asOfOf(rows: ToolResult<unknown>): string | null {
  for (const path of AS_OF_PATHS) {
    const value = valueAt(path, rows);
    if (typeof value === "string") return value;
  }
  return null;
}

/** The day a result is about: its as-of time, the time a journeys question asked for, or when it was fetched. */
const DATA_DAY_PATHS = [
  "data.asOf",
  "data.at",
  "data.query.time",
  "provenance.dataTime",
  "provenance.fetchedAt",
] as const;

function dataDayOf(rows: ToolResult<unknown>): string | null {
  for (const path of DATA_DAY_PATHS) {
    const value = valueAt(path, rows);
    if (typeof value === "string") return dayOfInstant(value);
  }
  return null;
}

interface Measured {
  readonly leaf: Leaf;
  readonly measure: Measure;
  /** Decimals the schema states for the value (x-decimals), else those it is written with. */
  readonly decimals: number;
}

function measured(leaf: Leaf): Measured | Failed {
  const where = leaf.path.join(".");
  if (leaf.value !== null && typeof leaf.value === "object") {
    return failed(
      "not_a_value",
      `${where} is ${Array.isArray(leaf.value) ? "a list" : "an object"}`,
    );
  }
  const node = leaf.node ? branchFor(leaf.node, leaf.value) : null;
  if (node === null) return failed("no_measure", `${where} has no schema`);
  const kind = classifyLeaf(leaf.field, node);
  switch (kind.kind) {
    case "measure":
      return { leaf, measure: kind.measure, decimals: declaredDecimals(node, leaf.value) };
    case "text":
      return failed("text_value", `${where} is a text; write a name as it stands`);
    case "not_a_value":
      return failed("not_a_value", `${where} is ${kind.why}`);
    default:
      return failed("no_measure", `${where} has no declared measure`);
  }
}

const VALUE_DECIMALS: ReadonlySet<Measure> = new Set([
  "minutes",
  "percent",
  "metres",
  "kmh",
  "count",
]);

const SHAPES_OF: Readonly<Partial<Record<Measure, readonly Shape[]>>> = {
  minutes: ["hm"],
  instant: ["date", "day", "month", "time"],
  date: ["date", "day", "month"],
  hour: ["end"],
};

interface Forms {
  readonly decimals: number | null;
  readonly shape: Shape | "rel" | "limit" | null;
  readonly unitCase: UnitCase;
}

const SHAPE_NAMES = ["hm", "date", "day", "month", "time", "end", "rel", "limit", "cmp"];

function formsOf(forms: readonly Form[]): Forms {
  const decimals = forms.find((form) => form === "0" || form === "1" || form === "2");
  const shape = forms.find((form) => SHAPE_NAMES.includes(form));
  return {
    decimals: decimals === undefined ? null : Number(decimals),
    shape: (shape ?? null) as Forms["shape"],
    unitCase: forms.includes("gen") ? "gen" : forms.includes("acc") ? "acc" : "nom",
  };
}

/** The minutes a punctuality share names in its field: punctual6Percent counts arrivals under 6 minutes late. */
const PUNCTUAL_LIMIT = /^punctual(\d{1,2})Percent$/;

function limitOf(first: Measured, forms: Forms, base: Base): Resolution {
  const limit = PUNCTUAL_LIMIT.exec(first.leaf.field);
  if (limit === null) {
    return failed(
      "form_not_permitted",
      "limit gives the minutes in the name of a punctuality share",
    );
  }
  if (forms.decimals !== null) return failed("form_not_permitted", "a limit takes no decimals");
  return {
    status: "value",
    ...base,
    other: null,
    operator: null,
    derivation: null,
    measure: "minutes",
    value: Number(limit[1]),
    decimals: 0,
    rounded: false,
    shape: "value",
  };
}

function shapeFor(measure: Measure, forms: Forms, derived: boolean): Shape | Failed {
  if (forms.shape === null) return "value";
  if (forms.shape === "rel") return failed("form_not_permitted", "rel is for a time of day");
  if (forms.shape === "limit")
    return failed("form_not_permitted", "limit is for a single punctuality share");
  if (forms.shape === "cmp") {
    return derived ? "cmp" : failed("form_not_permitted", "cmp is for a difference a-b");
  }
  if (!(SHAPES_OF[measure] ?? []).includes(forms.shape)) {
    return failed("form_not_permitted", `${forms.shape} is not a form of ${measure}`);
  }
  if (forms.shape === "hm" && forms.decimals !== null) {
    return failed("form_not_permitted", "hours and minutes take no decimals");
  }
  return forms.shape;
}

function decimalsFor(measure: Measure, natural: number, forms: Forms): number | Failed {
  if (forms.decimals === null) return natural;
  if (!VALUE_DECIMALS.has(measure)) {
    return failed("form_not_permitted", `${measure} takes no number of decimals`);
  }
  if (forms.decimals > natural) {
    return failed("form_not_permitted", `the value has ${natural} decimals; |${natural} or fewer`);
  }
  return forms.decimals;
}

function fieldOf(path: readonly string[]): string {
  return [...path].reverse().find((part) => !POSITION.test(part)) ?? "";
}

/** The row a value sits in: the path up to its last row number, or its parent object when it is in none. */
function rowOf(path: readonly string[]): string {
  let last = -1;
  path.forEach((part, index) => {
    if (POSITION.test(part)) last = index;
  });
  return last < 0 ? parentOf(path) : path.slice(0, last + 1).join(".");
}

function parentOf(path: readonly string[]): string {
  return path.slice(0, -1).join(".");
}

interface Resolved {
  readonly tool: ToolDefinition;
  readonly rows: ToolResult<unknown> & { ok: true };
  readonly call: TurnCall;
}

function callOf(reference: ReferenceSyntax, context: ResolveContext): Resolved | Failed {
  const call = context.calls.find((item) => item.number === reference.call);
  if (!call) {
    return (context.earlierCalls ?? []).includes(reference.call)
      ? failed(
          "earlier_turn",
          `call ${reference.call} belongs to an earlier question; call the tool again`,
        )
      : failed("unknown_call", `no call ${reference.call} in this question`);
  }
  const tool = ALL_TOOLS.find((item) => item.name === call.tool);
  if (!tool) return failed("unknown_call", `call ${reference.call} is no tool of this assistant`);
  const result = call.result as ToolResult<unknown>;
  if (typeof result !== "object" || result === null || result.ok !== true) {
    return failed("call_failed", `call ${reference.call} gave no result`);
  }
  const rows = rowsOfCall(tool, result);
  return rows?.ok
    ? { tool, rows, call }
    : failed("call_failed", `call ${reference.call} could not be read`);
}

function measuredAt(resolved: Resolved, segments: readonly string[]): Measured | Failed {
  const leaf = walk(
    resolved.rows,
    rowSchemaOf(resolved.tool),
    rowFormSegments(resolved.call.result, segments),
  );
  return "status" in leaf ? leaf : measured(leaf);
}

type Base = {
  readonly call: number;
  readonly tool: string;
  readonly path: string;
  readonly field: string;
  readonly dataDay: string | null;
  readonly unitCase: UnitCase;
};

/** Resolves one reference against the calls of this question. */
export function resolveReference(reference: ReferenceSyntax, context: ResolveContext): Resolution {
  const resolved = callOf(reference, context);
  if ("status" in resolved) return resolved;
  const first = measuredAt(resolved, reference.path);
  if ("status" in first) return first;
  const forms = formsOf(reference.forms);
  const base: Base = {
    call: reference.call,
    tool: resolved.tool.name,
    path: first.leaf.path.join("."),
    field: first.leaf.field,
    dataDay: dataDayOf(resolved.rows),
    unitCase: forms.unitCase,
  };
  if (reference.operator !== null && reference.other !== null) {
    return derived(resolved, first, reference.operator, reference.other, forms, base);
  }
  if (forms.shape === "rel") return relativeTime(first, asOfOf(resolved.rows), forms, base);
  if (forms.shape === "limit") return limitOf(first, forms, base);
  const plain = { ...base, other: null, operator: null, derivation: null, measure: first.measure };
  if (first.leaf.value === null) return { status: "missing", ...plain };
  const shape = shapeFor(first.measure, forms, false);
  if (typeof shape !== "string") return shape;
  const decimals = decimalsFor(first.measure, first.decimals, forms);
  if (typeof decimals !== "number") return decimals;
  const value = first.leaf.value as number | string;
  return { status: "value", ...plain, value, decimals, rounded: decimals < first.decimals, shape };
}

function relativeTime(first: Measured, asOf: string | null, forms: Forms, base: Base): Resolution {
  if (first.measure !== "instant") {
    return failed(
      "form_not_permitted",
      "rel counts the minutes from the result's as-of time to a time of day",
    );
  }
  if (forms.decimals !== null)
    return failed("form_not_permitted", "a relative time takes no decimals");
  if (asOf === null) return failed("derivation_not_permitted", "the result states no as-of time");
  const head = {
    ...base,
    other: null,
    operator: null,
    derivation: "relative_time" as const,
    measure: "minutes" as const,
  };
  if (first.leaf.value === null) return { status: "missing", ...head };
  const seconds = Math.abs(Date.parse(first.leaf.value as string) - Date.parse(asOf)) / 1000;
  return {
    status: "value",
    ...head,
    value: wholeMinutesTruncated(seconds),
    decimals: 0,
    rounded: false,
    shape: "value",
  };
}

function derived(
  resolved: Resolved,
  first: Measured,
  operator: Operator,
  otherSegments: readonly string[],
  forms: Forms,
  base: Base,
): Resolution {
  const second = measuredAt(resolved, otherSegments);
  if ("status" in second) return second;
  const derivation: DerivationId =
    OPERATORS[operator] === "share_of_counts" ? "share_of_counts" : "difference";
  const problem =
    operator === "/"
      ? shareProblem(first, second)
      : differenceProblem(resolved, operator, first, second, forms.shape === "cmp");
  if (problem !== null) return failed("derivation_not_permitted", problem);
  const measure: Measure =
    operator === "/" ? "percent" : first.measure === "instant" ? "minutes" : first.measure;
  const head = { ...base, other: second.leaf.path.join("."), operator, derivation, measure };
  if (first.leaf.value === null || second.leaf.value === null)
    return { status: "missing", ...head };
  if (operator === "/")
    return shareOf(first.leaf.value as number, second.leaf.value as number, forms, head);
  const [a, b] =
    first.measure === "instant"
      ? [
          Date.parse(first.leaf.value as string) / 60000,
          Date.parse(second.leaf.value as string) / 60000,
        ]
      : [first.leaf.value as number, second.leaf.value as number];
  const natural = first.measure === "instant" ? 0 : Math.max(first.decimals, second.decimals);
  return sumOrDifference(a, b, natural, operator, forms, head);
}

type View = Base & {
  readonly other: string;
  readonly operator: Operator;
  readonly derivation: DerivationId;
  readonly measure: Measure;
};

function shareOf(part: number, total: number, forms: Forms, view: View): Resolution {
  if (total === 0) return { status: "missing", ...view };
  if (total < 0 || part > total) {
    return failed(
      "derivation_not_permitted",
      "a part over its total needs a total of at least the part",
    );
  }
  if (forms.shape !== null) return failed("form_not_permitted", "a share takes only decimals");
  const decimals = forms.decimals ?? SHARE_OF_COUNTS_MIN_DECIMALS;
  if (decimals < SHARE_OF_COUNTS_MIN_DECIMALS) {
    return failed("form_not_permitted", "a share of counts is stated with at least one decimal");
  }
  return {
    status: "value",
    ...view,
    value: (part / total) * 100,
    decimals,
    rounded: false,
    shape: "value",
  };
}

function sumOrDifference(
  a: number,
  b: number,
  natural: number,
  operator: Operator,
  forms: Forms,
  view: View,
): Resolution {
  const shape = shapeFor(view.measure, forms, operator === "-");
  if (typeof shape !== "string") return shape;
  const decimals = decimalsFor(view.measure, natural, forms);
  if (typeof decimals !== "number") return decimals;
  const value = operator === "-" ? a - b : a + b;
  return { status: "value", ...view, value, decimals, rounded: decimals < natural, shape };
}

/** The path with its row numbers left out: two values of one field in rows of one table give the same. */
function fieldInTable(path: readonly string[]): string {
  return path.map((part) => (POSITION.test(part) ? "#" : part)).join(".");
}

/** The measures a difference with its direction written by code (`|cmp`) may compare across rows. */
const DIRECTED_ACROSS_ROWS: readonly Measure[] = [
  ...DIFFERENCE_MEASURES,
  "instant",
  "percent",
  "metres",
];

/** One field across rows of one table: a difference with its direction written by code, or a sum of counts. */
function acrossRowsPermitted(operator: Operator, measure: Measure, directed: boolean): boolean {
  if (operator === "-") return directed && DIRECTED_ACROSS_ROWS.includes(measure);
  return operator === "+" && measure === "count";
}

function timesProblem(
  resolved: Resolved,
  operator: Operator,
  a: Measured,
  b: Measured,
): string | null {
  if (operator !== "-") return "two times can only be subtracted";
  const sameStop = rowOf(a.leaf.path) === rowOf(b.leaf.path);
  const sameTrain =
    resolved.tool.name === "train_status" &&
    a.leaf.path[1] === "stops" &&
    b.leaf.path[1] === "stops";
  return sameStop || sameTrain ? null : "two times of one stop or of one train's stops";
}

/**
 * The pairs a difference or a sum may join (docs/assistant.md section 14.2): two values of one
 * measure of the same row in different fields; two times of the same stop or of the same train's
 * stops (a difference only); one field across rows of one table, as a difference with its
 * direction written by code (`a-b|cmp`), or as a sum of counts. Any other pair is refused.
 */
function differenceProblem(
  resolved: Resolved,
  operator: Operator,
  a: Measured,
  b: Measured,
  directed: boolean,
): string | null {
  if (a.measure !== b.measure) return `${a.measure} and ${b.measure} are not one unit`;
  if (a.leaf.path.join(".") === b.leaf.path.join(".")) return "the two paths are the same value";
  const acrossRows =
    fieldInTable(a.leaf.path) === fieldInTable(b.leaf.path) &&
    rowOf(a.leaf.path) !== rowOf(b.leaf.path);
  if (acrossRows && acrossRowsPermitted(operator, a.measure, directed)) return null;
  if (a.measure === "instant") return timesProblem(resolved, operator, a, b);
  if (!(DIFFERENCE_MEASURES as readonly string[]).includes(a.measure)) {
    return `a difference or sum is of minutes, seconds, counts, km/h or times, not of ${a.measure}`;
  }
  if (rowOf(a.leaf.path) === rowOf(b.leaf.path)) return null;
  return acrossRows
    ? "across rows of one table a difference needs |cmp, and a sum is of counts only"
    : "a difference or sum joins two fields of one row, or one field across rows of one table";
}

function shareProblem(part: Measured, total: Measured): string | null {
  if (part.measure !== "count" || total.measure !== "count") return "a share is of two counts";
  if (parentOf(part.leaf.path) !== parentOf(total.leaf.path)) {
    return "a count and its total sit in one row";
  }
  const field = fieldOf(part.leaf.path);
  return TOTAL_OF[field] === fieldOf(total.leaf.path)
    ? null
    : `${fieldOf(total.leaf.path)} is not the total of ${field}`;
}
