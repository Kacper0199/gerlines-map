import { describe, expect, it } from "vitest";
import transfer from "./fixtures/transfer.json" with { type: "json" };
import { chancesOf, gapsOf, type TransferTable } from "./transfer-model.ts";

const table = transfer.table as unknown as TransferTable;

describe("the transfer table as the explorer reads it", () => {
  it("gives one value per planned minute, null exactly where the band is not shown", () => {
    for (const cell of table.cells) {
      const minutes = chancesOf(table, cell);
      expect(minutes).toHaveLength(30);
      for (const band of cell.bands) {
        const own = minutes.slice(band.slack[0] - 1, band.slack[1]);
        expect(own.every(({ chance }) => (chance !== null) === band.shown)).toBe(true);
      }
    }
  });

  it("has no chance for a combination without a cell", () => {
    const minutes = chancesOf({ ...table, cells: [] }, { from: "sbahn", to: "sbahn", size: "hub" });
    expect(minutes.every(({ chance, pairs }) => chance === null && pairs === 0)).toBe(true);
    expect(gapsOf(minutes)).toEqual([{ from: 1, to: 30 }]);
  });

  it("joins neighbouring minutes without a chance into one gap", () => {
    const minute = (at: number, chance: number | null) => ({ minute: at, chance, pairs: 1 });
    expect(gapsOf([minute(1, null), minute(2, null), minute(3, 0.5), minute(4, null)])).toEqual([
      { from: 1, to: 2 },
      { from: 4, to: 4 },
    ]);
  });
});
