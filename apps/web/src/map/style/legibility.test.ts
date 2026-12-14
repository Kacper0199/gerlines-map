import { CATEGORY_KEYS, type CategoryKey } from "@gerlines/ui/tokens";
import { describe, expect, it } from "vitest";
import { operatorColour } from "../../modes/operator-colours.ts";
import { OPERATOR_GROUPS } from "../../modes/operator-groups.ts";
import { categoryColor, colorValue, hexToRgb, type ThemeName } from "../../theme/tokens.ts";
import { LIGHT_RING_RGB } from "../train-layers.ts";
import { BASEMAP, hillshadePalette } from "./palette.ts";

const GRAPHIC_FLOOR = 3;
const TEXT_FLOOR = 4.5;
const DELAYS = ["delay-ok", "delay-minor", "delay-major", "delay-severe"] as const;

function luminance(hex: string): number {
  const linear = hexToRgb(hex).map((channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return (
    0.2126 * (linear[0] as number) + 0.7152 * (linear[1] as number) + 0.0722 * (linear[2] as number)
  );
}

function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((high as number) + 0.05) / ((low as number) + 0.05);
}

/** Euclidean distance in OKLab times 100. */
function oklabDistance(first: string, second: string): number {
  const lab = (value: string) => {
    const [r, g, b] = hexToRgb(value).map((channel) => {
      const unit = channel / 255;
      return unit <= 0.04045 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  };
  const [a, b] = [lab(first), lab(second)];
  return 100 * Math.hypot(...a.map((value, at) => value - (b[at] as number)));
}

function hex(rgb: readonly number[]): string {
  return `#${rgb.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Measured exceptions: in Dark, Transdev and Unknown sit at 2.93 and 2.94:1 on the building fill, which shows from
 * zoom 13, where trains are chevrons on the track and rarely over a building.
 */
const DARK_BUILDING_EXCEPTIONS: Readonly<Record<string, number>> = {
  "operator transdev": 2.9,
  "operator unknown": 2.9,
};

function marks(theme: ThemeName): [string, string][] {
  const categories = (CATEGORY_KEYS as readonly CategoryKey[])
    .filter((key) => key !== "foreign")
    .map((key): [string, string] => [key, categoryColor(theme, key)]);
  const delays = DELAYS.map((name): [string, string] => [name, colorValue(name, theme)]);
  const operators = OPERATOR_GROUPS.map((group): [string, string] => [
    `operator ${group}`,
    operatorColour(group, theme),
  ]);
  return [...categories, ...delays, ...operators];
}

function fills(theme: ThemeName): [string, string][] {
  const base = BASEMAP[theme];
  const ground = Object.entries(base.ground).filter(
    (entry): entry is [string, string] => entry[1] !== null,
  );
  return [
    ["land", base.land],
    ["water", base.water],
    ["residential", base.landTint],
    ["building", base.building],
    ...ground,
  ];
}

describe("train marks on the light map", () => {
  const ring = hex(LIGHT_RING_RGB);

  it.each(marks("light"))("keeps %s at 3.85:1 or more against its white ring", (_name, color) => {
    expect(contrast(color, ring)).toBeGreaterThanOrEqual(3.85);
  });

  it("keeps the ring itself apart from the water and the woods, as a light edge", () => {
    for (const [name, fill] of fills("light").filter(
      ([key]) => key === "water" || key === "wood",
    )) {
      expect(contrast(ring, fill), name).toBeGreaterThan(1.3);
    }
  });
});

/** The ground under Terrain's relief where it paints its shadow or highlight in full. */
function underRelief(ground: string, paint: "shadow" | "highlight"): string {
  const [red, green, blue, alpha] = (
    /rgba\((\d+),(\d+),(\d+),([\d.]+)\)/.exec(hillshadePalette("terrain")[paint]) ?? []
  )
    .slice(1)
    .map(Number) as [number, number, number, number];
  const cover = [red, green, blue];
  return hex(
    hexToRgb(ground).map((value, at) =>
      Math.round(value * (1 - alpha) + (cover[at] as number) * alpha),
    ),
  );
}

describe("train marks on the relief of Terrain", () => {
  it("keeps the white ring apart from the woods where the relief lights them most", () => {
    const lit = underRelief(BASEMAP.light.ground.wood, "highlight");
    expect(contrast(hex(LIGHT_RING_RGB), lit)).toBeGreaterThanOrEqual(1.25);
  });

  it("keeps the rails of the relief, drawn in the label colour, at 3:1 where it shades the land most", () => {
    const shaded = underRelief(BASEMAP.light.land, "shadow");
    expect(contrast(BASEMAP.light.label, shaded)).toBeGreaterThanOrEqual(GRAPHIC_FLOOR);
  });
});

describe("train marks on the dark map", () => {
  it.each(marks("dark"))("keeps %s at 3:1 or more on every ground fill", (name, color) => {
    for (const [fill, value] of fills("dark")) {
      const floor =
        fill === "building" ? (DARK_BUILDING_EXCEPTIONS[name] ?? GRAPHIC_FLOOR) : GRAPHIC_FLOOR;
      expect(contrast(color, value), `${name} on ${fill}`).toBeGreaterThanOrEqual(floor);
    }
  });

  it("keeps the selection amber far above the floor on the lifted land", () => {
    expect(contrast(colorValue("primary", "dark"), BASEMAP.dark.land)).toBeGreaterThan(7);
  });
});

describe("borders on the land", () => {
  it.each(["light", "dark"] as const)(
    "keeps the Länder lines at 1.3:1 and the outline and country lines at 2.4:1 or more in %s",
    (theme) => {
      const land = BASEMAP[theme].land;
      expect(contrast(colorValue("map-boundary-state", theme), land)).toBeGreaterThanOrEqual(1.3);
      expect(contrast(colorValue("map-boundary-country", theme), land)).toBeGreaterThanOrEqual(2.4);
      expect(contrast(colorValue("map-outline", theme), land)).toBeGreaterThanOrEqual(2.4);
    },
  );

  it("keeps the dark Länder line apart from every road and the rail, so the dashes never read as a road", () => {
    const state = colorValue("map-boundary-state", "dark");
    const lines = [
      "map-road-path",
      "map-road-minor-casing",
      "map-road-minor",
      "map-road-major-casing",
      "map-road-major",
      "map-road-motorway-casing",
      "map-road-motorway",
      "map-rail",
    ] as const;
    for (const name of lines) {
      expect(oklabDistance(state, colorValue(name, "dark")), name).toBeGreaterThanOrEqual(2.5);
    }
  });
});

describe("map labels on their land halo", () => {
  it.each(["light", "dark"] as const)("reads place, city and water names in %s", (theme) => {
    const base = BASEMAP[theme];
    for (const label of [base.label, base.labelCity, base.labelWater]) {
      expect(contrast(label, base.land)).toBeGreaterThanOrEqual(TEXT_FLOOR);
    }
  });
});
