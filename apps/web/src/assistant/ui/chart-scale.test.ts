import { describe, expect, it } from "vitest";
import { barExtent, barSpan, linePath, linePoints } from "./chart-scale.ts";

const point = (value: number | null) => ({ label: "x", value, text: "x" });

describe("answer charts", () => {
  it("draws percentages on the whole hundred and negative values left of zero", () => {
    expect(barExtent([point(29)], "%")).toEqual({ min: 0, max: 100 });
    const extent = barExtent([point(-10), point(30)], "min");
    expect(barSpan(-10, extent)).toEqual({ left: 0, width: 25 });
    expect(barSpan(30, extent)).toEqual({ left: 25, width: 75 });
  });

  it("breaks the line where the data hold no value", () => {
    const places = linePoints([point(0), point(null), point(10)], 30, 20);
    expect(places[1]).toBeNull();
    expect(linePath(places)).toBe("M5.0 20.0M25.0 0.0");
  });
});
