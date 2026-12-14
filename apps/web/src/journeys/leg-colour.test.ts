import { contrastRatio } from "@gerlines/ui";
import { describe, expect, it } from "vitest";
import { colorValue } from "../theme/tokens.ts";
import { legColour, legPaint } from "./leg-colour.ts";

const CATEGORIES = ["hsr", "ld", "rfast", "reg", "sbahn", "urban", "bus", "other"] as const;

describe("legPaint", () => {
  it.each(["light", "dark"] as const)("reads at 4.5 to 1 on every category in %s", (theme) => {
    for (const category of CATEGORIES) {
      const paint = legPaint(category, theme);
      expect(contrastRatio(paint.color, paint.background)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("draws a night train hollow with ink text, as its mark on the map", () => {
    expect(legPaint("night", "dark")).toEqual({
      background: "transparent",
      color: colorValue("ink", "dark"),
      borderColor: legColour("night", "dark"),
    });
  });
});
