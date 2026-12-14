import type { StatsSummary } from "@gerlines/schema/stats";
import { describe, expect, it } from "vitest";
import { ranked } from "./rank.ts";

const row = (name: string, punctual6: number | null, meanDelayS: number | null) => ({
  id: name,
  name,
  summary: { punctual6, meanDelayS, cancelledShare: null } as StatsSummary,
});

const ROWS = [row("Bremen", 0.9, 60), row("Aachen", 0.7, 200), row("Celle", null, null)];
const names = (column: Parameters<typeof ranked>[1]) =>
  ranked(ROWS, column, "de").map((entry) => entry.name);

describe("ranked", () => {
  it("puts the least punctual and the longest mean delay first and rows without a value last", () => {
    expect(names("punctual")).toEqual(["Aachen", "Bremen", "Celle"]);
    expect(names("mean")).toEqual(["Aachen", "Bremen", "Celle"]);
  });

  it("falls back to the name where no row has a value, and sorts names by the alphabet", () => {
    expect(names("cancelled")).toEqual(["Aachen", "Bremen", "Celle"]);
    expect(names("name")).toEqual(["Aachen", "Bremen", "Celle"]);
  });
});
