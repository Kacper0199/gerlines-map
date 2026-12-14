import { describe, expect, it } from "vitest";
import { z } from "zod";
import { json } from "./response.ts";

describe("json", () => {
  it("describes the answer with the output side of the schema", () => {
    const schema = z.object({ at: z.string().default("now"), count: z.number().optional() });

    expect(json(schema, "The answer")).toEqual({
      description: "The answer",
      content: {
        "application/json": {
          schema: {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "object",
            properties: { at: { type: "string", default: "now" }, count: { type: "number" } },
            required: ["at"],
            additionalProperties: false,
          },
        },
      },
    });
  });
});
