import { describe, expect, it } from "vitest";
import { z } from "zod";
import { columnForm, expandTables, packTables, TABLE_TEXT, table } from "../src/table.ts";
import { TOOLS } from "../src/tools/index.ts";
import { CONVERSATIONS } from "./cases.ts";
import { replay, toolNamed } from "./conversation.ts";

describe.each(CONVERSATIONS)("tables of $id", (conversation) => {
  it("expand from columns to exactly the row objects of the row form, and pack back", async () => {
    const columns = await replay(conversation);
    const rows = await replay(conversation, "rows");
    conversation.steps.forEach((step, i) => {
      const rowResult = rows.results[i];
      expect(columns.rows[i], `step ${i}`).toStrictEqual(rowResult);
      if (!rowResult?.ok) return;
      expect(
        { ...rowResult, data: packTables(toolNamed(step.tool).data, rowResult.data) },
        `step ${i}`,
      ).toStrictEqual(columns.results[i]);
    });
  });
});

it("explains the column form in the description of every tool with a table, and only there", () => {
  for (const tool of TOOLS) {
    const hasTable = columnForm(tool.data) !== tool.data;
    expect(tool.description.endsWith(TABLE_TEXT), tool.name).toBe(hasTable);
  }
  expect(
    TOOLS.filter((tool) => columnForm(tool.data) !== tool.data).map((tool) => tool.name),
  ).toEqual([
    "train_status",
    "stats",
    "segment_profile",
    "journeys",
    "journey_reliability",
    "data_status",
  ]);
});

describe("a table", () => {
  const Time = z.strictObject({ scheduled: z.string(), predicted: z.string().nullable() });
  const Row = z.union([
    z.strictObject({ status: z.literal("known"), name: z.string(), arrival: Time.nullable() }),
    z.strictObject({ status: z.literal("missing"), name: z.string(), reason: z.string() }),
  ]);
  const Data = z.strictObject({ stops: table(Row, 3) });
  const data = {
    stops: [
      { status: "known", name: "A", arrival: null },
      { status: "known", name: "B", arrival: { scheduled: "t", predicted: null } },
      { status: "missing", name: "C", reason: "gone" },
    ],
  };

  it("writes the keys once, dotted for nested fields, a missing branch field as null", () => {
    expect(packTables(Data, data)).toStrictEqual({
      stops: {
        columns: ["status", "name", "arrival.scheduled", "arrival.predicted", "reason"],
        rows: [
          ["known", "A", null, null, null],
          ["known", "B", "t", null, null],
          ["missing", "C", null, null, "gone"],
        ],
      },
    });
    expect(columnForm(Data).safeParse(packTables(Data, data)).success).toBe(true);
  });

  it("gives back the row objects exactly", () => {
    expect(expandTables(Data, packTables(Data, data))).toStrictEqual(data);
  });

  it("refuses rows the columns could not give back exactly", () => {
    const shapes = [
      z.strictObject({ a: z.string().optional() }),
      z.strictObject({ a: z.strictObject({ b: z.string().nullable() }).nullable() }),
      z.strictObject({ a: table(z.strictObject({ b: z.string() }), 2) }),
      z.union([
        z.strictObject({ a: z.string(), b: z.string() }),
        z.strictObject({ a: z.string(), c: z.string() }),
      ]),
    ];
    const reasons = [/optional/, /never null/, /itself a table/, /without a literal key/];
    shapes.forEach((row, i) => {
      expect(() => columnForm(z.strictObject({ list: table(row, 2) }))).toThrow(reasons[i]);
    });
  });
});
