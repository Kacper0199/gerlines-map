import { describe, expect, it } from "vitest";
import { rowFormSegments } from "../src/column-paths.ts";
import { ground } from "../src/index.ts";
import { frozenSet, turnOf } from "./frozen.ts";

const train = { calls: turnOf("train-typical"), language: "en" as const };
const station = { calls: turnOf("stats-station"), language: "en" as const };

interface PackedTable {
  readonly columns: readonly string[];
  readonly rows: readonly unknown[][];
}

function tableOf(set: string, call: number, field: string): PackedTable {
  const result = frozenSet(set).calls[call]?.result as { data: Record<string, PackedTable> };
  return result.data[field] as PackedTable;
}

describe("a path read off the column form", () => {
  it("names the same cell as the row form, for every cell of two tables", () => {
    for (const [context, set, call, field] of [
      [train, "train-typical", 0, "stops"],
      [station, "stats-station", 1, "byCategory"],
    ] as const) {
      const table = tableOf(set, call, field);
      let cells = 0;
      table.rows.forEach((_, row) => {
        table.columns.forEach((name, column) => {
          const byPosition = ground(`{{${call}:${field}.rows.${row}.${column}}}`, context);
          const byName = ground(`{{${call}:${field}.${row}.${name}}}`, context);
          expect(byPosition.answer).toBe(byName.answer);
          const reasons = (grounded: typeof byName) =>
            grounded.refusals.map((refusal) =>
              refusal.kind === "reference" ? [refusal.reason, refusal.detail] : [refusal.kind],
            );
          expect(reasons(byPosition)).toEqual(reasons(byName));
          expect(byPosition.references[0]?.path).toBe(byName.references[0]?.path);
          cells += 1;
        });
      });
      expect(cells).toBeGreaterThan(20);
    }
  });

  it("renders what the model pointed at", () => {
    expect(ground("{{1:byCategory.rows.0.4}}", station).answer).toBe("29.0%");
    expect(ground("{{1:byCategory.0.punctual6Percent}}", station).answer).toBe("29.0%");
    const predicted = tableOf("train-typical", 0, "stops").columns.indexOf("arrival.predicted");
    const reference = ground(`{{0:stops.rows.2.${predicted}}}`, train).references[0];
    expect(reference?.path).toBe("data.stops.2.arrival.predicted");
    expect(reference?.text).toBe("17:09");
  });

  it("takes a row by a code it holds, the same row as by its position", () => {
    const table = tableOf("stats-station", 1, "byCategory");
    const code = table.columns.indexOf("category");
    table.rows.forEach((row, index) => {
      const byCode = ground(`{{1:byCategory.${String(row[code])}.punctual6Percent}}`, station);
      const byPosition = ground(`{{1:byCategory.${index}.punctual6Percent}}`, station);
      expect(byCode.ok).toBe(true);
      expect(byCode.answer).toBe(byPosition.answer);
      expect(byCode.references[0]?.path).toBe(byPosition.references[0]?.path);
    });
    expect(ground("{{1:byCategory.hsr.punctual6Percent}}", station).answer).toBe("29.0%");
    expect(ground("{{1:byCategory.hsr.cancelled/byCategory.hsr.stops}}", station).refusals).toEqual(
      [],
    );
  });

  it("joins two cells of one row in a permitted derivation", () => {
    const stops = tableOf("stats-station", 1, "byCategory").columns;
    const cancelled = stops.indexOf("cancelled");
    const total = stops.indexOf("stops");
    expect(
      ground(`{{1:byCategory.rows.0.${cancelled}/byCategory.rows.0.${total}}}`, station).answer,
    ).toBe(ground("{{1:byCategory.0.cancelled/byCategory.0.stops}}", station).answer);
  });

  it("leaves every other path as it is, so its failure stays the resolver's", () => {
    const result = frozenSet("stats-station").calls[1]?.result;
    expect(rowFormSegments(result, ["summary", "stops"])).toEqual(["summary", "stops"]);
    expect(rowFormSegments(result, ["byCategory", "rows", "99", "4"])).toEqual([
      "byCategory",
      "rows",
      "99",
      "4",
    ]);
    expect(rowFormSegments(result, ["byCategory", "rows", "0", "99"])).toEqual([
      "byCategory",
      "rows",
      "0",
      "99",
    ]);
    expect(rowFormSegments(result, ["summary", "rows", "0", "1"])).toEqual([
      "summary",
      "rows",
      "0",
      "1",
    ]);
    for (const draft of [
      "{{1:byCategory.rows.99.4}}",
      "{{1:byCategory.rows.0.99}}",
      "{{1:byCategory.rows.0}}",
      "{{1:byCategory.express.punctual6Percent}}",
      "{{1:byCategory.punctual6Percent}}",
      "{{1:summary.rows.0.1}}",
    ]) {
      expect(ground(draft, station).refusals[0]).toMatchObject({
        kind: "reference",
        reason: "unknown_path",
      });
    }
  });
});
