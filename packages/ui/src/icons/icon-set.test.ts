import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PHOSPHOR_SET, type PhosphorWeight } from "./phosphor-set.ts";
import { phosphorModule } from "./phosphor-source.ts";

function readGlyph(glyph: string, weight: PhosphorWeight): string {
  const file = weight === "regular" ? glyph : `${glyph}-${weight}`;
  return readFileSync(
    new URL(
      `../../node_modules/@phosphor-icons/core/assets/${weight}/${file}.svg`,
      import.meta.url,
    ),
    "utf8",
  );
}

describe("icon set", () => {
  it("gives every Phosphor glyph one meaning only", () => {
    const glyphs = Object.values(PHOSPHOR_SET).map((pick) => pick.glyph);
    expect(new Set(glyphs).size).toBe(glyphs.length);
  });

  it("holds exactly what the generator writes from the pinned package", () => {
    const generated = readFileSync(new URL("./phosphor.generated.ts", import.meta.url), "utf8");
    expect(generated).toBe(phosphorModule(PHOSPHOR_SET, readGlyph));
  });

  it("names no icon both in the Phosphor set and among the rail glyphs", () => {
    const rail = readFileSync(new URL("./rail.tsx", import.meta.url), "utf8");
    const names = [...rail.matchAll(/export const (\w+)Icon/g)].flatMap((match) => match[1] ?? []);
    expect(names.length).toBeGreaterThanOrEqual(16);
    expect(names.filter((name) => name in PHOSPHOR_SET)).toEqual([]);
  });

  it("refuses a glyph that is not plain paths", () => {
    const circle = '<svg viewBox="0 0 256 256"><circle r="4"/></svg>';
    expect(() =>
      phosphorModule({ Odd: { glyph: "odd", weights: ["regular"] } }, () => circle),
    ).toThrow(/odd/);
  });
});
