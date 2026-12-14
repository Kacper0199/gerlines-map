import { contrastRatio } from "@gerlines/ui";
import { describe, expect, it } from "vitest";
import type { Palette, Rgb } from "../motion/frame.ts";
import { colorValue, trainPalette } from "../theme/tokens.ts";
import {
  BADGE_RIM,
  badgeBox,
  badgeFill,
  badgeFills,
  badgeHex,
  badgeInk,
  badgeTextPx,
  edgeContrast,
} from "./badge-look.ts";
import { MAP_STYLES, themeForStyle } from "./style/map-styles.ts";
import { mapPalette } from "./style/palette.ts";

const HEX = /^#[0-9a-f]{6}$/i;

function hexesIn(value: unknown): string[] {
  if (typeof value === "string") return HEX.test(value) ? [value] : [];
  if (value && typeof value === "object") return Object.values(value).flatMap(hexesIn);
  return [];
}

/** Every colour each style paints the ground with, and for imagery a sweep of the whole colour cube. */
function groundsOf(style: (typeof MAP_STYLES)[number]): string[] {
  const own = hexesIn(mapPalette(style));
  if (style !== "satellite") return own;
  const steps = [0, 32, 64, 96, 128, 160, 192, 224, 255];
  const cube = steps.flatMap((r) =>
    steps.flatMap((g) => steps.map((b) => badgeHex([r, g, b] as Rgb))),
  );
  return [...own, ...cube];
}

function coloursOf(palette: Palette): Rgb[] {
  return [
    ...Object.values(palette.fill),
    ...Object.values(palette.delay ?? {}),
    ...Object.values(palette.operator ?? {}),
  ];
}

describe("badge text size", () => {
  it("grows with the zoom without a step", () => {
    let previous = badgeTextPx(10);
    for (let zoom = 10; zoom <= 21; zoom += 0.01) {
      const size = badgeTextPx(zoom);
      expect(size).toBeGreaterThanOrEqual(previous);
      expect(size - previous).toBeLessThan(0.02);
      previous = size;
    }
    expect(badgeTextPx(10.5)).toBe(10);
    expect(badgeTextPx(19)).toBe(15);
    expect(badgeTextPx(22)).toBe(17);
  });

  it("keeps padding and corners in proportion to the text", () => {
    const small = badgeBox(10);
    const large = badgeBox(15);
    expect(large.height / small.height).toBeCloseTo(1.5, 1);
    expect(small.radius).toBeLessThan(small.height / 2);
    expect(small.padding[1]).toBeLessThan(small.padding[3]);
  });
});

describe("badge fill", () => {
  it("is the train's own colour on the light map", () => {
    for (const colour of coloursOf(trainPalette("light"))) {
      expect(badgeFill(colour, "light")).toEqual(colour);
    }
  });

  it("is the sign tone of the same class on the dark map: S-Bahn green for an S-Bahn", () => {
    const dark = trainPalette("dark");
    const light = trainPalette("light");
    expect(badgeFill(dark.fill.sbahn, "dark")).toEqual(light.fill.sbahn);
    expect(badgeFill(dark.fill.reg, "dark")).toEqual(light.fill.reg);
    expect(badgeFill(dark.delay?.severe ?? [0, 0, 0], "dark")).toEqual(light.delay?.severe);
    expect(badgeFill(dark.operator?.netinera ?? [0, 0, 0], "dark")).toEqual(
      light.operator?.netinera,
    );
  });

  it("never gives one dark colour two different sign tones", () => {
    const dark = coloursOf(trainPalette("dark"));
    const light = coloursOf(trainPalette("light"));
    const seen = new Map<string, string>();
    dark.forEach((colour, index) => {
      const key = badgeHex(colour);
      const tone = badgeHex(light[index] as Rgb);
      expect(seen.get(key) ?? tone).toBe(tone);
      seen.set(key, tone);
    });
  });

  it("keeps a colour it does not know", () => {
    expect(badgeFill([1, 2, 3], "dark")).toEqual([1, 2, 3]);
  });

  it("writes an S-Bahn in white", () => {
    expect(badgeInk(trainPalette("light").fill.sbahn)).toEqual([255, 255, 255]);
  });
});

describe("badge contrast on every style", () => {
  for (const style of MAP_STYLES) {
    const theme = themeForStyle(style);
    it(`${style}: the text reads at 4.5:1 on every category, delay and operator fill`, () => {
      for (const fill of badgeFills(theme)) {
        const ratio = contrastRatio(badgeHex(badgeInk(fill)), badgeHex(fill));
        expect(ratio, `${badgeHex(fill)} on ${style}`).toBeGreaterThanOrEqual(4.5);
      }
    });

    it(`${style}: the edge stands 3:1 off every ground colour`, () => {
      for (const ground of groundsOf(style)) {
        expect(edgeContrast(ground), `${ground} on ${style}`).toBeGreaterThanOrEqual(3);
      }
    });
  }

  it("the selection keyline stands 3:1 off the rim on both themes", () => {
    for (const theme of ["dark", "light"] as const) {
      expect(contrastRatio(colorValue("primary", theme), BADGE_RIM)).toBeGreaterThanOrEqual(3);
    }
  });
});
