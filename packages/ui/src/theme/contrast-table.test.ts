import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { backdropPixel, contrastRatio, mixOklab, overlay } from "./contrast.ts";
import {
  type ColorName,
  colorValue,
  DELAY_KEYS,
  DELAY_PILL_COLORS,
  GLASS_FILTER,
  GLASS_TEXT,
  glassFilterCss,
  MAP_STYLE_WORST_AREA,
  SHADOW_TOKENS,
  SPACING_TOKENS,
  type ThemeName,
  TRANSLUCENCY_TOKENS,
  type TranslucencyTier,
} from "./tokens.ts";

const THEMES: readonly ThemeName[] = ["dark", "light"];
const TEXT = 4.5;
const PART = 3;

const buttonSource = readFileSync(new URL("../components/ui/button.tsx", import.meta.url), "utf8");

function buttonAlpha(state: "hover" | "active"): number {
  const match = new RegExp(`${state}:bg-ink/(\\d+)`).exec(buttonSource);
  if (match === null) throw new Error(`the solid button has no ${state} ink alpha`);
  return Number(match[1]) / 100;
}

const generated = readFileSync(new URL("../styles/theme.generated.css", import.meta.url), "utf8");

function mixFormula(
  declaration: string,
  theme: ThemeName,
): { first: string; share: number; second: string } {
  const block =
    theme === "dark"
      ? generated.slice(0, generated.indexOf(':root[data-theme="light"]'))
      : generated.slice(generated.indexOf(':root[data-theme="light"]'));
  const pattern = new RegExp(
    `${declaration}: color-mix\\(in oklab, var\\(--gl-([a-z-]+)\\) (\\d+)%, var\\(--gl-([a-z-]+)\\)\\)`,
  );
  const match = pattern.exec(block);
  if (match === null) throw new Error(`${declaration} is not a colour mix in the ${theme} theme`);
  return {
    first: colorValue(match[1] as ColorName, theme),
    share: Number(match[2]) / 100,
    second: colorValue(match[3] as ColorName, theme),
  };
}

function derived(theme: ThemeName) {
  const surface = colorValue("surface", theme);
  const ink = colorValue("ink", theme);
  const selectionHover = mixFormula("--gl-selection-hover", theme);
  const selectionActive = mixFormula("--gl-selection-active", theme);
  return {
    selectionHover: mixOklab(selectionHover.first, selectionHover.second, selectionHover.share),
    selectionActive: mixOklab(selectionActive.first, selectionActive.second, selectionActive.share),
    solidHover: overlay(ink, surface, buttonAlpha("hover")),
    solidActive: overlay(ink, surface, buttonAlpha("active")),
  };
}

type Pair = readonly [
  name: string,
  foreground: (theme: ThemeName) => string,
  background: (theme: ThemeName) => string,
];

const token = (name: ColorName) => (theme: ThemeName) => colorValue(name, theme);
const state = (pick: keyof ReturnType<typeof derived>) => (theme: ThemeName) =>
  derived(theme)[pick];

const TEXT_PAIRS: readonly Pair[] = [
  ["ink on surface (body, cards, live bar)", token("ink"), token("surface")],
  ["ink on raised (secondary buttons, fields, pressed tabs)", token("ink"), token("neutral")],
  ["ink on raised hover", token("ink"), token("raised-hover")],
  ["ink on raised pressed", token("ink"), token("raised-active")],
  ["ink on a platter (grouped sections)", token("ink"), token("platter")],
  ["muted ink on surface (secondary text, scheduled times)", token("ink-muted"), token("surface")],
  ["muted ink on raised (placeholders, captions in fields)", token("ink-muted"), token("neutral")],
  ["muted ink on raised hover", token("ink-muted"), token("raised-hover")],
  ["muted ink on a platter", token("ink-muted"), token("platter")],
  [
    "muted ink on the opaque glass (switch, map buttons, time dock)",
    token("ink-muted-glass"),
    token("glass"),
  ],
  ["ink on the opaque glass", token("ink"), token("glass")],
  ["muted ink on the opaque switch track", token("ink-muted-glass"), token("glass-track")],
  ["ink on the switch thumb (chosen side)", token("ink"), token("switch-thumb")],
  ["text on selection fill (Follow button)", token("on-primary"), token("primary")],
  ["text on selection hover", token("on-primary"), state("selectionHover")],
  ["text on selection pressed", token("on-primary"), state("selectionActive")],
  ["text on the solid ink button", token("on-ink"), token("ink")],
  ["text on the solid ink button, hover", token("on-ink"), state("solidHover")],
  ["text on the solid ink button, pressed", token("on-ink"), state("solidActive")],
  ["selection text on surface", token("primary-text"), token("surface")],
  ...DELAY_KEYS.flatMap((key): Pair[] => {
    const { text, fill, onFill } = DELAY_PILL_COLORS[key];
    const inText: Pair[] = text
      ? [
          [`delay ${key} text on surface`, token(text), token("surface")],
          [`delay ${key} text on a platter`, token(text), token("platter")],
          [`delay ${key} text on raised`, token(text), token("neutral")],
        ]
      : [];
    return [...inText, [`delay ${key} pill text on its fill`, token(onFill), token(fill)]];
  }),
  [
    "error as text on surface (dark only uses it as text; light keeps it for borders)",
    token("error"),
    token("surface"),
  ],
  ["map labels on land", token("map-label"), token("map-land")],
  ["map city labels on land", token("map-label-city"), token("map-land")],
  ["map labels on tinted land", token("map-label"), token("map-land-tint")],
  ["map labels on the woods", token("map-label"), token("map-wood")],
  ["water labels on water", token("map-label-water"), token("map-water")],
];

const PART_PAIRS: readonly Pair[] = [
  ["focus ring on surface", token("focus"), token("surface")],
  ["focus ring on raised", token("focus"), token("neutral")],
  ["focus ring on land", token("focus"), token("map-land")],
  ["focus ring on the opaque glass", token("focus"), token("glass")],
  ["live dot on surface", token("live"), token("surface")],
  ["live dot on the opaque glass", token("live"), token("glass")],
  [
    "strong hairline on surface (the only edge under more contrast)",
    token("hairline-strong"),
    token("surface"),
  ],
  ["strong hairline on the opaque glass", token("hairline-strong"), token("glass")],
  ["checked switch (ink) on its raised track", token("ink"), token("neutral")],
  ["switch and checkbox border on surface", token("passed"), token("surface")],
  ["error icon on surface", token("error"), token("surface")],
  ["error icon on raised", token("error"), token("neutral")],
  ["switch thumb on its raised track", token("ink-muted"), token("neutral")],
  ["progress dot and route on surface", token("primary-text"), token("surface")],
  ["hsr mark on land", token("cat-hsr"), token("map-land")],
  ["long distance mark on land", token("cat-ld"), token("map-land")],
  ["regional express mark on land", token("cat-rfast"), token("map-land")],
  ["regional mark on land", token("cat-reg"), token("map-land")],
  ["S-Bahn mark on land", token("cat-sbahn"), token("map-land")],
  ["hsr mark on surface (legend)", token("cat-hsr"), token("surface")],
  ["long distance mark on surface", token("cat-ld"), token("surface")],
  ["regional express mark on surface", token("cat-rfast"), token("surface")],
  ["regional mark on surface", token("cat-reg"), token("surface")],
  ["S-Bahn mark on surface", token("cat-sbahn"), token("surface")],
  [
    "foreign mark on surface (legend, before its 70 percent)",
    token("cat-foreign"),
    token("surface"),
  ],
  ["foreign mark on land (before its 70 percent)", token("cat-foreign"), token("map-land")],
  ["delay ok swatch on surface", token("delay-ok"), token("surface")],
  ["delay minor swatch on surface", token("delay-minor"), token("surface")],
  ["delay minor on land", token("delay-minor"), token("map-land")],
  ["delay major swatch on surface", token("delay-major"), token("surface")],
  ["delay severe swatch on surface", token("delay-severe"), token("surface")],
  ["delay ok on land", token("delay-ok"), token("map-land")],
  ["delay major on land", token("delay-major"), token("map-land")],
  ["delay severe on land", token("delay-severe"), token("map-land")],
];

describe.each(THEMES)("%s theme: every text pair reaches 4.5", (theme) => {
  it.each(TEXT_PAIRS)("%s", (_name, foreground, background) => {
    expect(contrastRatio(foreground(theme), background(theme))).toBeGreaterThanOrEqual(TEXT);
  });
});

const DARK_ONLY_PART_PAIRS: readonly Pair[] = [
  ["selection fill on land", token("primary"), token("map-land")],
  ["selection fill on surface", token("primary"), token("surface")],
];

describe("dark theme: pairs that only the dark theme meets (the light ones are recorded below)", () => {
  it.each(DARK_ONLY_PART_PAIRS)("%s", (_name, foreground, background) => {
    expect(contrastRatio(foreground("dark"), background("dark"))).toBeGreaterThanOrEqual(PART);
  });
});

describe.each(THEMES)("%s theme: every interface part pair reaches 3", (theme) => {
  it.each(PART_PAIRS)("%s", (_name, foreground, background) => {
    expect(contrastRatio(foreground(theme), background(theme))).toBeGreaterThanOrEqual(PART);
  });
});

interface Gap {
  readonly name: string;
  readonly theme: ThemeName;
  readonly foreground: ColorName;
  readonly background: ColorName;
  readonly needs: number;
  readonly floor: number;
}

/** Pairs below their requirement, kept with their measured floor so a token change shows up here. */
const KNOWN_GAPS: readonly Gap[] = [
  {
    name: "selection fill on land",
    theme: "light",
    foreground: "primary",
    background: "map-land",
    needs: PART,
    floor: 2.0,
  },
  {
    name: "selection fill on surface",
    theme: "light",
    foreground: "primary",
    background: "surface",
    needs: PART,
    floor: 2.3,
  },
  {
    name: "selection text on raised (selection text stays on surfaces, never on a raised fill)",
    theme: "light",
    foreground: "primary-text",
    background: "neutral",
    needs: TEXT,
    floor: 4.3,
  },
  {
    name: "muted ink on the pressed fill (a pressed fill carries ink text only)",
    theme: "dark",
    foreground: "ink-muted",
    background: "raised-active",
    needs: TEXT,
    floor: 4.1,
  },
  {
    name: "switch thumb against its track (the thumb is told by its shadow and the label colour, below)",
    theme: "dark",
    foreground: "switch-thumb",
    background: "glass-track",
    needs: PART,
    floor: 1.4,
  },
  {
    name: "switch thumb against its track (the thumb is told by its shadow and the label colour, below)",
    theme: "light",
    foreground: "switch-thumb",
    background: "glass-track",
    needs: PART,
    floor: 1.2,
  },
];

describe.each(THEMES)(
  "%s theme: the side switch has a second cue beside the thumb fill",
  (theme) => {
    it("draws the thumb with a shadow", () => {
      expect(SHADOW_TOKENS[theme].thumb.length).toBeGreaterThan(0);
    });

    it("writes the chosen side in ink and the other in muted ink on glass, both readable and apart", () => {
      const chosen = colorValue("ink", theme);
      const other = colorValue("ink-muted-glass", theme);
      expect(contrastRatio(chosen, colorValue("switch-thumb", theme))).toBeGreaterThanOrEqual(TEXT);
      expect(contrastRatio(other, colorValue("glass-track", theme))).toBeGreaterThanOrEqual(TEXT);
      expect(contrastRatio(chosen, other)).toBeGreaterThanOrEqual(1.8);
    });
  },
);

describe("pairs that fall short and are proposed for change", () => {
  it.each(KNOWN_GAPS)("$name in the $theme theme stays at its recorded floor", (gap) => {
    const ratio = contrastRatio(
      colorValue(gap.foreground, gap.theme),
      colorValue(gap.background, gap.theme),
    );
    expect(ratio).toBeLessThan(gap.needs);
    expect(ratio).toBeGreaterThanOrEqual(gap.floor);
  });
});

type PairKind = "body" | "text" | "part";

interface TierPair {
  readonly name: string;
  readonly foreground: ColorName | ((theme: ThemeName) => string);
  readonly kind: PairKind;
  /** A part that must read over any pixel at all, like the focus ring. */
  readonly always?: boolean;
}

const ON_GLASS_TEXT: readonly TierPair[] = [
  { name: "ink", foreground: "ink", kind: "body" },
  { name: "muted ink on glass", foreground: "ink-muted-glass", kind: "text" },
  {
    name: "selection text on glass",
    foreground: (theme) => GLASS_TEXT["selection-text"][theme],
    kind: "text",
  },
  ...DELAY_KEYS.flatMap((key): TierPair[] => {
    const text = DELAY_PILL_COLORS[key].text;
    return text ? [{ name: `delay ${key} text`, foreground: text, kind: "text" }] : [];
  }),
  { name: "focus ring", foreground: "focus", kind: "part", always: true },
  { name: "live dot", foreground: "live", kind: "part" },
];

/** What each glass tier carries. */
const TIER_PAIRS: Readonly<Record<TranslucencyTier, readonly TierPair[]>> = {
  panel: ON_GLASS_TEXT,
  popover: ON_GLASS_TEXT,
  glass: [
    { name: "ink", foreground: "ink", kind: "body" },
    { name: "muted ink on glass", foreground: "ink-muted-glass", kind: "text" },
    { name: "focus ring", foreground: "focus", kind: "part", always: true },
    { name: "live dot", foreground: "live", kind: "part" },
  ],
  "glass-icon": [{ name: "ink icon", foreground: "ink", kind: "part", always: true }],
  "glass-track": [
    { name: "ink", foreground: "ink", kind: "body" },
    {
      name: "muted ink on glass (the side not chosen)",
      foreground: "ink-muted-glass",
      kind: "text",
    },
  ],
};

/**
 * The two floors of a glass tier (DESIGN.md, Translucency). Over the hardest area a map style draws, every text
 * reaches 4.5 and every part 3. Over a pixel no style draws as an area, pure white under the dark theme and pure
 * black under the light one, body text still reaches 4.5, every other text 3, and the focus ring 3.
 */
const ANY_PIXEL: Readonly<Record<ThemeName, string>> = { dark: "#FFFFFF", light: "#000000" };
const NEEDS_ON_STYLE: Readonly<Record<PairKind, number>> = { body: TEXT, text: TEXT, part: PART };

function needsOnAnyPixel(pair: TierPair): number | null {
  if (pair.kind === "body") return TEXT;
  if (pair.kind === "text") return PART;
  return pair.always ? PART : null;
}

type MapStyleKind = keyof typeof MAP_STYLE_WORST_AREA;
const STYLES = Object.keys(MAP_STYLE_WORST_AREA) as MapStyleKind[];

function stylesOf(theme: ThemeName): MapStyleKind[] {
  return STYLES.filter((style) => MAP_STYLE_WORST_AREA[style].theme === theme);
}

function colourOf(pair: TierPair, theme: ThemeName): string {
  return typeof pair.foreground === "function"
    ? pair.foreground(theme)
    : colorValue(pair.foreground, theme);
}

function glassOver(
  tier: TranslucencyTier,
  theme: ThemeName,
  pixel: string,
  alpha?: number,
): string {
  const token = TRANSLUCENCY_TOKENS[tier];
  return overlay(
    colorValue(token.base, theme),
    backdropPixel(pixel, GLASS_FILTER[theme]),
    alpha ?? token.alpha[theme],
  );
}

interface Check {
  readonly tier: TranslucencyTier;
  readonly name: string;
  readonly over: string;
  readonly pixel: string;
  readonly needs: number;
  readonly pair: TierPair;
}

function checksOf(tier: TranslucencyTier, theme: ThemeName): Check[] {
  return TIER_PAIRS[tier].flatMap((pair) => {
    const onStyles = stylesOf(theme).map((style) => ({
      tier,
      name: pair.name,
      over: `the ${style} style`,
      pixel: MAP_STYLE_WORST_AREA[style].pixel,
      needs: NEEDS_ON_STYLE[pair.kind],
      pair,
    }));
    const anywhere = needsOnAnyPixel(pair);
    return anywhere === null
      ? onStyles
      : [
          ...onStyles,
          {
            tier,
            name: pair.name,
            over: "any pixel",
            pixel: ANY_PIXEL[theme],
            needs: anywhere,
            pair,
          },
        ];
  });
}

function tierPasses(tier: TranslucencyTier, theme: ThemeName, alpha: number): boolean {
  return checksOf(tier, theme).every(
    (check) =>
      contrastRatio(colourOf(check.pair, theme), glassOver(tier, theme, check.pixel, alpha)) >=
      check.needs,
  );
}

/** The lowest alpha in steps of 0.01 at which every pair of the tier passes both floors. */
function alphaFloor(tier: TranslucencyTier, theme: ThemeName): number {
  for (let step = 0; step <= 100; step += 1) {
    if (tierPasses(tier, theme, step / 100)) return step / 100;
  }
  return Number.POSITIVE_INFINITY;
}

const TIERS = Object.keys(TRANSLUCENCY_TOKENS) as TranslucencyTier[];

describe("the glass filter as the contrast model sees it", () => {
  it("caps a white map pixel under the dark theme and lifts a black one under the light theme", () => {
    expect(backdropPixel("#FFFFFF", GLASS_FILTER.dark)).toBe("#999999");
    expect(backdropPixel("#000000", GLASS_FILTER.dark)).toBe("#000000");
    expect(backdropPixel("#000000", GLASS_FILTER.light)).toBe("#1D1D1D");
    expect(backdropPixel("#FFFFFF", GLASS_FILTER.light)).toBe("#FFFFFF");
  });

  it("writes the filter blur first, then saturate, contrast and brightness", () => {
    expect(glassFilterCss(GLASS_FILTER.dark)).toBe("blur(24px) saturate(1.8) brightness(0.6)");
    expect(glassFilterCss(GLASS_FILTER.light)).toBe(
      "blur(24px) saturate(1.8) contrast(0.8) brightness(1.15)",
    );
  });

  it("names a worst area for each of the four map styles, two per theme", () => {
    expect(stylesOf("dark")).toEqual(["dark", "satellite"]);
    expect(stylesOf("light")).toEqual(["light", "terrain"]);
  });
});

describe.each(THEMES)("%s theme: glass tiers over the map", (theme) => {
  it.each(TIERS.flatMap((tier) => checksOf(tier, theme)))(
    "$name on the $tier tier over $over reaches $needs",
    ({ tier, pixel, needs, pair }) => {
      expect(
        contrastRatio(colourOf(pair, theme), glassOver(tier, theme, pixel)),
      ).toBeGreaterThanOrEqual(needs);
    },
  );

  it.each(TIERS)("the %s tier sits at or above its opacity floor", (tier) => {
    expect(TRANSLUCENCY_TOKENS[tier].alpha[theme]).toBeGreaterThanOrEqual(alphaFloor(tier, theme));
  });

  it.each(TIERS)("the %s tier is translucent enough to show the map", (tier) => {
    expect(TRANSLUCENCY_TOKENS[tier].alpha[theme]).toBeLessThanOrEqual(0.8);
  });

  it.each(["panel", "popover"] as const)(
    "the opaque base of the %s tier carries the same pairs without glass",
    (tier) => {
      const base = colorValue(TRANSLUCENCY_TOKENS[tier].base, theme);
      for (const pair of TIER_PAIRS[tier]) {
        expect(contrastRatio(colourOf(pair, theme), base)).toBeGreaterThanOrEqual(
          NEEDS_ON_STYLE[pair.kind],
        );
      }
    },
  );
});

describe("opacity floors (DESIGN.md, Translucency; a token or filter change shows up here)", () => {
  it.each([
    ["panel", "dark", 0.5],
    ["popover", "dark", 0.51],
    ["glass", "dark", 0.53],
    ["glass-icon", "dark", 0.13],
    ["glass-track", "dark", 0.53],
    ["panel", "light", 0.72],
    ["popover", "light", 0.72],
    ["glass", "light", 0.64],
    ["glass-icon", "light", 0.33],
    ["glass-track", "light", 0.58],
  ] as const)("%s in the %s theme has the floor %s", (tier, theme, floor) => {
    expect(alphaFloor(tier, theme)).toBe(floor);
  });
});

describe("derived colours", () => {
  it("mixes in oklab like the browser: white and black half and half is the mid grey", () => {
    expect(mixOklab("#FFFFFF", "#000000", 0.5)).toBe("#636363");
    expect(mixOklab("#336699", "#336699", 0.3)).toBe("#336699");
  });

  it("lays a translucent colour over its background in sRGB", () => {
    expect(overlay("#000000", "#FFFFFF", 0.5)).toBe("#808080");
  });
});

describe("target sizes", () => {
  it("keeps the desktop target at 40 px and the phone target at 44 px, over the 24 px minimum of WCAG 2.5.8", () => {
    expect(SPACING_TOKENS.target).toBe(40);
    expect(SPACING_TOKENS["target-phone"]).toBe(44);
    expect(SPACING_TOKENS.target).toBeGreaterThanOrEqual(24);
  });
});

describe("hover on raised controls", () => {
  it("reads at least 1.2:1 against rest in the dark theme", () => {
    expect(
      contrastRatio(colorValue("raised-hover", "dark"), colorValue("neutral", "dark")),
    ).toBeGreaterThanOrEqual(1.2);
  });
});
