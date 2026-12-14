import { describe, expect, it } from "vitest";
import { propertyRuns } from "./arbitraries.ts";

describe("propertyRuns", () => {
  it("runs the full count by default and when asked for it", () => {
    expect(propertyRuns({ full: 200, quick: 50 }, {})).toBe(200);
    expect(propertyRuns({ full: 200, quick: 50 }, { GEO_PROPERTY_RUNS: "" })).toBe(200);
    expect(propertyRuns({ full: 200, quick: 50 }, { GEO_PROPERTY_RUNS: "full" })).toBe(200);
  });

  it("runs the fixed smaller count on the quick tier", () => {
    expect(propertyRuns({ full: 200, quick: 50 }, { GEO_PROPERTY_RUNS: "quick" })).toBe(50);
  });

  it("refuses an unknown tier and a quick count that is not smaller than the full one", () => {
    expect(() => propertyRuns({ full: 200, quick: 50 }, { GEO_PROPERTY_RUNS: "fast" })).toThrow(
      /GEO_PROPERTY_RUNS/,
    );
    expect(() => propertyRuns({ full: 50, quick: 50 }, { GEO_PROPERTY_RUNS: "quick" })).toThrow(
      /smaller/,
    );
  });
});
