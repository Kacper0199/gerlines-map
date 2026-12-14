import { describe, expect, it } from "vitest";
import { isRecord } from "./guards.ts";

describe("isRecord", () => {
  it("accepts plain and parsed objects", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord(JSON.parse('{"type":"FeatureCollection"}'))).toBe(true);
    expect(isRecord(Object.create(null))).toBe(true);
  });

  it("refuses null, arrays and every primitive", () => {
    for (const value of [null, undefined, [], [1], "x", 0, true, 1n]) {
      expect(isRecord(value)).toBe(false);
    }
  });
});
