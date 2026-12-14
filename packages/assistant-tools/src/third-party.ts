import { emittedJsonSchema } from "./json-schema.ts";
import type { ToolResult } from "./result.ts";
import type { ToolDefinition } from "./tool.ts";

/** A string of a result that came from outside GerLines' own vocabulary, and where it sits. */
export interface ThirdPartyString {
  /** Dotted path in the result, such as `data.results.0.name`. */
  readonly path: string;
  readonly text: string;
}

type Schema = {
  readonly type?: string | readonly string[];
  readonly const?: unknown;
  readonly properties?: Readonly<Record<string, Schema>>;
  readonly items?: Schema | false;
  readonly prefixItems?: readonly Schema[];
  readonly anyOf?: readonly Schema[];
  readonly oneOf?: readonly Schema[];
  readonly "x-third-party-text"?: boolean;
};

const schemas = new WeakMap<ToolDefinition, Schema>();

function schemaOf(tool: ToolDefinition): Schema {
  let schema = schemas.get(tool);
  if (schema === undefined) {
    schema = emittedJsonSchema(tool.output, "output") as Schema;
    schemas.set(tool, schema);
  }
  return schema;
}

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function fits(schema: Schema, value: unknown): boolean {
  if (schema.const !== undefined) return schema.const === value;
  const actual = typeOf(value);
  const types = schema.type === undefined ? [] : [schema.type].flat();
  if (
    types.length > 0 &&
    !types.includes(actual) &&
    !(actual === "integer" && types.includes("number"))
  ) {
    return false;
  }
  if (actual !== "object" || schema.properties === undefined) return true;
  const record = value as Record<string, unknown>;
  return Object.entries(schema.properties).every(
    ([key, property]) => property.const === undefined || property.const === record[key],
  );
}

function walk(schema: Schema, value: unknown, path: string[], out: ThirdPartyString[]): void {
  const branches = schema.anyOf ?? schema.oneOf;
  if (branches) {
    const branch = branches.find((candidate) => fits(candidate, value));
    if (branch) walk(branch, value, path, out);
    return;
  }
  if (typeof value === "string") {
    if (schema["x-third-party-text"] === true) out.push({ path: path.join("."), text: value });
    return;
  }
  walkInside(schema, value, path, out);
}

function itemSchema(schema: Schema, index: number): Schema | undefined {
  if (schema.prefixItems) return schema.prefixItems[index];
  return schema.items === false ? undefined : schema.items;
}

function walkInside(schema: Schema, value: unknown, path: string[], out: ThirdPartyString[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, i) => {
      const items = itemSchema(schema, i);
      if (items) walk(items, item, [...path, String(i)], out);
    });
    return;
  }
  if (typeof value !== "object" || value === null || !schema.properties) return;
  const record = value as Record<string, unknown>;
  for (const [key, property] of Object.entries(schema.properties)) {
    if (key in record) walk(property, record[key], [...path, key], out);
  }
}

/**
 * Every string of a tool result that came from outside GerLines' own vocabulary (station, train,
 * line and operator names, headsigns, Land and source names, the user's own query, notices), with
 * its path, as the tool's output schema marks it. A model adapter wraps exactly these as data.
 * An error result holds none.
 */
export function thirdPartyStrings(
  tool: ToolDefinition,
  result: ToolResult<unknown>,
): ThirdPartyString[] {
  if (!result.ok) return [];
  const out: ThirdPartyString[] = [];
  walk(schemaOf(tool), result, [], out);
  return out;
}
