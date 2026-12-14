import { describe, expect, it } from "vitest";
import { bandIndex, TIP_WIDTH, tipLeft } from "./frame.tsx";
import {
  bandColumns,
  bandHeight,
  columnPath,
  extremeLabelY,
  labelX,
  niceMax,
  tickValues,
} from "./geometry.ts";

describe("niceMax", () => {
  it("rounds a maximum share up to a step that gives clean ticks", () => {
    expect(niceMax(0.148)).toBe(0.2);
    expect(niceMax(0.081)).toBe(0.1);
    expect(niceMax(0.32)).toBe(0.4);
    expect(niceMax(1)).toBe(1);
    expect(niceMax(0)).toBe(0.1);
  });
});

describe("tickValues", () => {
  it("gives three ticks from zero to the maximum", () => {
    expect(tickValues(0.2)).toEqual([0, 0.1, 0.2]);
  });
});

describe("columnPath", () => {
  it("rounds only the data end and starts on the baseline", () => {
    const path = columnPath(10, 20, 8, 30, 3);
    expect(path.startsWith("M10 50")).toBe(true);
    expect(path).toContain("A3 3");
  });
  it("keeps a very short bar square so the radius never exceeds the bar", () => {
    expect(columnPath(0, 0, 8, 2, 3)).not.toContain("A");
  });
});

describe("bandIndex", () => {
  it("maps a pointer offset to the mark band it falls in and clamps the ends", () => {
    expect(bandIndex(0, 240, 24)).toBe(0);
    expect(bandIndex(25, 240, 24)).toBe(2);
    expect(bandIndex(239, 240, 24)).toBe(23);
    expect(bandIndex(-30, 240, 24)).toBe(0);
    expect(bandIndex(400, 240, 24)).toBe(23);
  });
});

describe("bandColumns", () => {
  it("gives every band an equal slot and centres a column of at most 24 px in it", () => {
    const columns = bandColumns(7, 334);
    expect(columns).toHaveLength(7);
    expect(columns[0]?.slotX).toBe(0);
    expect(columns[6]?.slotX).toBeCloseTo((334 / 7) * 6, 6);
    expect(columns.every((column) => column.barWidth === 24)).toBe(true);
    expect(columns[3]?.center).toBeCloseTo((334 / 7) * 3.5, 6);
    expect(columns[3]?.barX).toBeCloseTo((334 / 7) * 3.5 - 12, 6);
  });

  it("narrows the column on a tight plot and keeps an 8 px gap between columns", () => {
    const columns = bandColumns(7, 140);
    expect(columns[0]?.barWidth).toBe(12);
  });
});

describe("labelX", () => {
  it("keeps a centred label inside the plot at both ends", () => {
    expect(labelX(20, 54, 300)).toBe(27);
    expect(labelX(150, 54, 300)).toBe(150);
    expect(labelX(290, 40, 300)).toBe(280);
  });
});

describe("bandHeight", () => {
  it("draws a band above zero at least 2 px tall and a zero band not at all", () => {
    expect(bandHeight(0, 0.75, 100)).toBe(0);
    expect(bandHeight(0.001, 0.75, 100)).toBe(2);
    expect(bandHeight(0.375, 0.75, 100)).toBe(50);
  });
});

describe("tipLeft", () => {
  it("puts the tooltip right of a mark in the left half and left of it in the right half", () => {
    expect(tipLeft(60, 320)).toBe(68);
    expect(tipLeft(260, 320)).toBe(260 - 8 - TIP_WIDTH);
  });
  it("keeps the whole tooltip inside the chart near either edge", () => {
    expect(tipLeft(150, 320)).toBe(320 - TIP_WIDTH);
    expect(tipLeft(170, 320)).toBeGreaterThanOrEqual(0);
    expect(tipLeft(150, 260)).toBeLessThanOrEqual(260 - TIP_WIDTH);
    expect(tipLeft(310, 320)).toBeGreaterThanOrEqual(0);
    expect(tipLeft(5, 320) + TIP_WIDTH).toBeLessThanOrEqual(320);
  });
  it("is wide enough for a title and a row on one line each", () => {
    expect(TIP_WIDTH).toBeGreaterThanOrEqual(176);
  });
});

describe("extremeLabelY", () => {
  const top = 14;
  const height = 100;
  const yOf = (share: number) => top + height - share * height;

  it("sits just above the bar when no neighbour or line is in the way", () => {
    const shares = [0.4, 0.9, 0.5];
    expect(extremeLabelY(shares, 1, null, top, height)).toBe(yOf(0.9) - 4);
  });

  it("rises above a taller neighbour so the number does not run into its bar", () => {
    const shares = [0.8, 0.3, 0.5];
    expect(extremeLabelY(shares, 1, null, top, height)).toBe(yOf(0.8) - 4);
  });

  it("skips missing hours when it looks at the neighbours", () => {
    expect(extremeLabelY([null, 0.3, null], 1, null, top, height)).toBe(yOf(0.3) - 4);
    expect(extremeLabelY([0.3], 0, null, top, height)).toBe(yOf(0.3) - 4);
  });

  it("is dropped when the label would sit on the average line", () => {
    const shares = [0.55, 0.5, 0.52];
    expect(extremeLabelY(shares, 1, 0.58, top, height)).toBeNull();
    expect(extremeLabelY(shares, 1, 0.2, top, height)).not.toBeNull();
  });
});
