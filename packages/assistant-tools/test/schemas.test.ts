import { describe, expect, it } from "vitest";
import { z } from "zod";
import { emittedJsonSchema } from "../src/json-schema.ts";
import { LedgerSnapshot } from "../src/ledger.ts";
import { ErrorResult } from "../src/result.ts";
import { ThirdPartyNotice } from "../src/text.ts";
import { TOOLS } from "../src/tools/index.ts";

function snapshot(schema: z.ZodType, io: "input" | "output"): string {
  return `${JSON.stringify(emittedJsonSchema(schema, io), null, 2)}\n`;
}

describe.each(TOOLS.map((tool) => ({ name: tool.name, tool })))(
  "JSON Schema of $name",
  ({ name, tool }) => {
    it("matches the committed input schema", async () => {
      await expect(snapshot(tool.input, "input")).toMatchFileSnapshot(
        `../schemas/${name}.input.json`,
      );
    });

    it("matches the committed output schema", async () => {
      await expect(snapshot(tool.output, "output")).toMatchFileSnapshot(
        `../schemas/${name}.output.json`,
      );
    });

    it("takes an object with no other keys, as model tool definitions require", () => {
      const schema = z.toJSONSchema(tool.input, { io: "input" }) as Record<string, unknown>;
      expect(schema.type).toBe("object");
      expect(schema.additionalProperties).toBe(false);
    });

    it("marks every third-party text field", () => {
      const text = snapshot(tool.output, "output");
      if (text.includes("Text from a third-party feed")) {
        expect(text).toContain('"x-third-party-text": true');
      }
    });

    it("has a description written out for a model", () => {
      expect(tool.description.length).toBeGreaterThan(200);
      expect(tool.description).not.toMatch(/TODO|FIXME/);
    });
  },
);

it("matches the committed schemas of the error result, the ledger snapshot and notices", async () => {
  await expect(snapshot(ErrorResult, "output")).toMatchFileSnapshot("../schemas/error.output.json");
  await expect(snapshot(LedgerSnapshot, "output")).toMatchFileSnapshot("../schemas/ledger.json");
  await expect(snapshot(ThirdPartyNotice, "output")).toMatchFileSnapshot(
    "../schemas/third-party-notice.json",
  );
});

it("keeps every tool's name and description, the model's prompt, in a committed file", async () => {
  const tools = TOOLS.map((tool) => ({ name: tool.name, description: tool.description }));
  await expect(`${JSON.stringify(tools, null, 2)}\n`).toMatchFileSnapshot("../schemas/tools.json");
});

it("lists every tool once, in a fixed order", () => {
  expect(TOOLS.map((tool) => tool.name)).toEqual([
    "find",
    "station",
    "train_status",
    "stats",
    "segment_profile",
    "journeys",
    "journey_reliability",
    "data_status",
  ]);
});
