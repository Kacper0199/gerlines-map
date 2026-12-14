import { describe, expect, it } from "vitest";
import { emittedJsonSchema, PATTERN_KEY } from "../src/json-schema.ts";
import { ErrorResult } from "../src/result.ts";
import { thirdPartyStrings } from "../src/third-party.ts";
import { TOOLS } from "../src/tools/index.ts";
import { CONVERSATIONS } from "./cases.ts";
import { replay, toolNamed } from "./conversation.ts";

type Node = Record<string, unknown>;

/** Every string leaf of a JSON Schema with how it is classified, or `unclassified`. */
function stringLeaves(schema: Node, path: string, out: { path: string; kind: string }[]): void {
  for (const key of ["anyOf", "oneOf", "allOf"] as const) {
    const branches = schema[key];
    if (Array.isArray(branches)) {
      branches.forEach((branch, i) => {
        stringLeaves(branch as Node, `${path}|${i}`, out);
      });
    }
  }
  const properties = schema.properties as Record<string, Node> | undefined;
  if (properties) {
    for (const [key, property] of Object.entries(properties)) {
      stringLeaves(property, `${path}.${key}`, out);
    }
  }
  if (schema.items) stringLeaves(schema.items as Node, `${path}[]`, out);
  if (Array.isArray(schema.prefixItems)) {
    (schema.prefixItems as Node[]).forEach((item, i) => {
      stringLeaves(item, `${path}[${i}]`, out);
    });
  }
  if (schema.type === "string") out.push({ path, kind: kindOf(schema) });
}

/** How a string field is classified: third-party, our own text, or a closed form. */
function kindOf(schema: Node): string {
  if (schema["x-third-party-text"] === true) return "third-party";
  if (schema["x-own-text"] === true) return "own";
  if (schema.enum !== undefined || schema.const !== undefined) return "enum";
  if (schema.format !== undefined) return "format";
  if (schema.pattern !== undefined || schema[PATTERN_KEY] !== undefined) return "pattern";
  return "unclassified";
}

describe.each(TOOLS.map((tool) => ({ name: tool.name, tool })))("strings of $name", ({ tool }) => {
  it("are each ours (enum, format, pattern, own text) or marked third-party", () => {
    const leaves: { path: string; kind: string }[] = [];
    stringLeaves(emittedJsonSchema(tool.output, "output"), "", leaves);
    expect(leaves.filter((leaf) => leaf.kind === "unclassified").map((leaf) => leaf.path)).toEqual(
      [],
    );
  });
});

it("classifies every string of the error result", () => {
  const leaves: { path: string; kind: string }[] = [];
  stringLeaves(emittedJsonSchema(ErrorResult, "output"), "", leaves);
  expect(leaves.filter((leaf) => leaf.kind === "unclassified").map((leaf) => leaf.path)).toEqual(
    [],
  );
  expect(leaves.some((leaf) => leaf.kind === "third-party")).toBe(false);
});

describe.each(CONVERSATIONS)("third-party strings of $id", (conversation) => {
  it("are found with their paths, and only strings the schema marks", async () => {
    const run = await replay(conversation);
    conversation.steps.forEach((step, i) => {
      const result = run.results[i];
      if (!result) return;
      const found = thirdPartyStrings(toolNamed(step.tool), result);
      for (const { path, text } of found) {
        const value = path.split(".").reduce<unknown>((node, key) => {
          return (node as Record<string, unknown>)[key];
        }, result);
        expect(value).toBe(text);
      }
      if (!result.ok) expect(found).toEqual([]);
    });
  });
});

it("names every station, train and operator name of a find result", async () => {
  const conversation = CONVERSATIONS.find((c) => c.id === "find-trains");
  if (!conversation) throw new Error("missing case");
  const run = await replay(conversation);
  const result = run.results[0];
  if (!result?.ok) throw new Error("no result");
  const paths = new Set(thirdPartyStrings(toolNamed("find"), result).map((found) => found.path));
  const results = (result.data as { results: Record<string, unknown>[] }).results;
  results.forEach((item, i) => {
    for (const field of ["name", "title", "operator", "origin", "destination", "line"]) {
      const value = item[field];
      if (typeof value === "string" && !/^[TSLPOJ]\d+$/.test(value)) {
        expect(paths, `${field} of result ${i}`).toContain(`data.results.${i}.${field}`);
      }
    }
  });
  expect(paths).toContain("data.query");
});
