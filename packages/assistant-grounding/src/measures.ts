import { emittedJsonSchema, type ToolDefinition } from "@gerlines/assistant-tools";

/**
 * What a value of a tool result measures, which decides its unit and the forms it may be rendered
 * in. The unit comes from the tool package's result schema: from the unit in the field name
 * (docs/assistant.md section 11: delayMinutes, punctual6Percent, latencyMs), from the schema's
 * format (date-time, date) or pattern (a month). Counts and the hour of the hourly statistics carry
 * no unit in the schema; this package declares them (`declared_here`) and the tool package is asked
 * to declare them itself. Any other number has no measure and is never rendered.
 */
export const MEASURES = [
  "minutes",
  "seconds",
  "milliseconds",
  "percent",
  "count",
  "metres",
  "kmh",
  "instant",
  "date",
  "month",
  "hour",
  "platform",
  "name",
  "category",
] as const;
export type Measure = (typeof MEASURES)[number];

export type MeasureBasis = "field_name" | "schema_format" | "declared_here";

export type LeafKind =
  | { readonly kind: "measure"; readonly measure: Measure; readonly basis: MeasureBasis }
  | { readonly kind: "text" }
  | { readonly kind: "not_a_value"; readonly why: string }
  | { readonly kind: "no_measure" };

const UNIT_IN_NAME: readonly (readonly [RegExp, Measure])[] = [
  [/Minutes(?:Asked|Before|After)?$/, "minutes"],
  [/Seconds$/, "seconds"],
  [/Ms$/, "milliseconds"],
  [/Percent$/, "percent"],
  [/Metres$/, "metres"],
  [/Kmh$/, "kmh"],
];

/** Train and line names a reference may render as they stand: ICE 606 needs no invented ICE. */
/**
 * Text fields a reference may show as they stand: a train's number, line, product and title, and
 * of the tools at the map's instant a warning's event and headline, a board row's destination,
 * a running train's next stop and the registry's statement. Real drafts cite these by reference;
 * code then copies the text, which is at least as exact as a model writing it out.
 */
export const IDENTIFIER_FIELDS = new Set([
  "trainNumber",
  "number",
  "line",
  "productName",
  "title",
  "event",
  "headline",
  "towards",
  "nextStop",
  "statement",
]);

const PLATFORM_FIELDS = new Set([
  "platform",
  "platformScheduled",
  "platformActual",
  "scheduledPlatform",
]);

/** Integers that are a position or an id, not a quantity: never rendered as a number. */
const POSITIONS = new Set([
  "index",
  "position",
  "eva",
  "offset",
  "group",
  "nextStopsFrom",
  "fromStopIndex",
  "retryAfterSeconds",
  "httpStatus",
]);

/** Counts the schemas type as plain integers without a unit; declared here until the tool package does. */
export const DECLARED_COUNTS: ReadonlySet<string> = new Set([
  "stops",
  "cancelled",
  "additional",
  "noData",
  "observed",
  "observedArrivals",
  "platformChanged",
  "observedCarried",
  "observedPropagated",
  "foreignStops",
  "unassignedStops",
  "total",
  "runs",
  "patternRuns",
  "minRuns",
  "segmentsTotal",
  "legs",
  "count",
  "days",
  "sourcesTotal",
  "trainsToday",
  "linesTotal",
  "journeysTotal",
  "journeysLeftOut",
  "changes",
  "unrated",
  "removedByFilter",
  "category",
  "product",
  "operator",
  "preset",
  "maxChanges",
  "stopsTotal",
  "stopsAhead",
  "stopsWithForecast",
  "units",
  "cars",
]);

/** The hour of the day of an hourly statistics row, 0 to 23. */
const DECLARED_HOURS = new Set(["hour"]);

const MONTH_PATTERN = "^\\d{4}-\\d{2}$";

export type SchemaNode = Readonly<Record<string, unknown>>;

function typesOf(node: SchemaNode): string[] {
  const type = node.type;
  if (typeof type === "string") return [type];
  return Array.isArray(type) ? (type as string[]) : [];
}

function measureKind(measure: Measure, basis: MeasureBasis): LeafKind {
  return { kind: "measure", measure, basis };
}

function stringKind(node: SchemaNode): LeafKind {
  if (node.enum !== undefined || node.const !== undefined) {
    return { kind: "not_a_value", why: "a code word" };
  }
  if (node.format === "date-time") return measureKind("instant", "schema_format");
  if (node.format === "date") return measureKind("date", "schema_format");
  if (node.pattern === MONTH_PATTERN) return measureKind("month", "schema_format");
  return { kind: "text" };
}

function numberKind(field: string, integer: boolean): LeafKind {
  if (POSITIONS.has(field)) return { kind: "not_a_value", why: "a position or an id" };
  const named = UNIT_IN_NAME.find(([pattern]) => pattern.test(field));
  if (named) return measureKind(named[1], "field_name");
  if (DECLARED_HOURS.has(field)) return measureKind("hour", "declared_here");
  if (DECLARED_COUNTS.has(field) && integer) return measureKind("count", "declared_here");
  return { kind: "no_measure" };
}

/** What a leaf of a result is, from its field name and its schema node. */
export function classifyLeaf(field: string, node: SchemaNode): LeafKind {
  const types = typesOf(node).filter((type) => type !== "null");
  if (node["x-third-party-text"] === true) {
    if (PLATFORM_FIELDS.has(field)) return measureKind("platform", "field_name");
    return IDENTIFIER_FIELDS.has(field) ? measureKind("name", "field_name") : { kind: "text" };
  }
  if (types.includes("boolean")) return { kind: "not_a_value", why: "a yes or no" };
  if (types.includes("string")) {
    return field === "category" && node.enum !== undefined
      ? measureKind("category", "field_name")
      : stringKind(node);
  }
  if (types.includes("integer") || types.includes("number")) {
    return numberKind(field, types.includes("integer"));
  }
  return { kind: "not_a_value", why: "not a single value" };
}

const rowSchemas = new WeakMap<ToolDefinition, SchemaNode>();

/** The JSON Schema of a tool's success result in row form, as the tool package emits it. */
export function rowSchemaOf(tool: ToolDefinition): SchemaNode {
  let schema = rowSchemas.get(tool);
  if (schema === undefined) {
    schema = emittedJsonSchema(tool.rowOutput, "output") as SchemaNode;
    rowSchemas.set(tool, schema);
  }
  return schema;
}

export function branchesOf(node: SchemaNode): SchemaNode[] {
  const options = (node.anyOf ?? node.oneOf) as SchemaNode[] | undefined;
  return options ? options.flatMap(branchesOf) : [node];
}

function fits(node: SchemaNode, value: unknown): boolean {
  if (node.const !== undefined) return node.const === value;
  const types = typesOf(node);
  if (types.length === 0) return true;
  if (value === null) return types.includes("null");
  if (Array.isArray(value)) return types.includes("array");
  if (typeof value === "object") {
    if (!types.includes("object")) return false;
    const properties = (node.properties ?? {}) as Record<string, SchemaNode>;
    const record = value as Record<string, unknown>;
    return Object.entries(properties).every(
      ([key, property]) => property.const === undefined || property.const === record[key],
    );
  }
  if (typeof value === "number") return types.includes("number") || types.includes("integer");
  return types.includes(typeof value);
}

/** The branch of a node that describes `value`; for null, the branch that is not null. */
export function branchFor(node: SchemaNode, value: unknown): SchemaNode | null {
  const options = branchesOf(node);
  if (value === null) {
    return options.find((option) => !typesOf(option).every((type) => type === "null")) ?? null;
  }
  return options.find((option) => fits(option, value)) ?? null;
}

/** The schema of an object's field or a list's item. */
export function childSchema(node: SchemaNode, key: string | number): SchemaNode | null {
  if (typeof key === "number") {
    const prefix = node.prefixItems as SchemaNode[] | undefined;
    if (prefix) return prefix[key] ?? null;
    const items = node.items;
    return typeof items === "object" && items !== null ? (items as SchemaNode) : null;
  }
  const properties = node.properties as Record<string, SchemaNode> | undefined;
  return properties?.[key] ?? null;
}

export interface SchemaLeaf {
  readonly path: string;
  readonly field: string;
  readonly kind: LeafKind;
}

/**
 * Every leaf of a tool's row-form result with what it is, lists written as `#`: what the
 * renderer can say about each value of that tool, and what it refuses.
 */
export function schemaLeaves(tool: ToolDefinition): SchemaLeaf[] {
  const out: SchemaLeaf[] = [];
  const data = childSchema(rowSchemaOf(tool), "data");
  if (data) walkLeaves(data, ["data"], out);
  return out;
}

function walkLeaves(node: SchemaNode, path: readonly string[], out: SchemaLeaf[]): void {
  for (const branch of branchesOf(node)) walkBranch(branch, path, out);
}

function walkBranch(branch: SchemaNode, path: readonly string[], out: SchemaLeaf[]): void {
  const types = typesOf(branch);
  if (types.includes("object") || branch.properties !== undefined) {
    const properties = (branch.properties ?? {}) as Record<string, SchemaNode>;
    for (const [key, child] of Object.entries(properties)) walkLeaves(child, [...path, key], out);
    return;
  }
  if (types.includes("array")) {
    const items = childSchema(branch, 0);
    if (items) walkLeaves(items, [...path, "#"], out);
    return;
  }
  if (!(types.length > 0 && types.every((type) => type === "null"))) addLeaf(branch, path, out);
}

function addLeaf(branch: SchemaNode, path: readonly string[], out: SchemaLeaf[]): void {
  const field = [...path].reverse().find((part) => part !== "#") ?? "";
  const joined = path.join(".");
  if (!out.some((leaf) => leaf.path === joined)) {
    out.push({ path: joined, field, kind: classifyLeaf(field, branch) });
  }
}
