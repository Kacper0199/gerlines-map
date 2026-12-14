import { z } from "zod";

/** An OpenAPI response with a JSON body described by the output side of a zod schema. */
export function json(schema: z.ZodType, description: string) {
  return {
    description,
    content: { "application/json": { schema: z.toJSONSchema(schema, { io: "output" }) } },
  };
}
