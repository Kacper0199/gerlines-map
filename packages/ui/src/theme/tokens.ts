export type ThemeName = "dark" | "light";

export const THEME_NAMES: readonly ThemeName[] = ["dark", "light"];
export const DEFAULT_THEME: ThemeName = "dark";

export interface ColorToken {
  readonly light: string;
  readonly dark?: string;
}

export const COLOR_TOKENS = {
  primary: { light: "#F08C00", dark: "#FFB000" },
  "on-primary": { light: "#1B1A18", dark: "#17181A" },
  "primary-text": { light: "#A85F00", dark: "#FFB000" },
  secondary: { light: "#5F97DE" },
  neutral: { light: "#F1F1F1", dark: "#26282D" },
  "raised-hover": { light: "#EAEAEA", dark: "#33353B" },
  "raised-active": { light: "#E1E1E1", dark: "#383A41" },
  platter: { light: "#F7F7F7", dark: "#1C1D1F" },
  surface: { light: "#FFFFFF", dark: "#111214" },
  "panel-tint": { light: "#FFFFFF", dark: "#0F1012" },
  ink: { light: "#1B1A18", dark: "#F1EFEA" },
  "on-ink": { light: "#FFFFFF", dark: "#111214" },
  "ink-muted": { light: "#5F5B54", dark: "#A09D96" },
  "ink-muted-glass": { light: "#4A4640", dark: "#B4B1AA" },
  hairline: { light: "#E8E8E8", dark: "#242527" },
  edge: { light: "#EFEFEF", dark: "#323335" },
  "hairline-strong": { light: "#929190", dark: "#6B6C6D" },
  glass: { light: "#FFFFFF", dark: "#202126" },
  "glass-track": { light: "#ECE9E2", dark: "#202126" },
  "switch-thumb": { light: "#FFFFFF", dark: "#3A3C43" },
  passed: { light: "#8C877D", dark: "#66676B" },
  focus: { light: "#1B1A18", dark: "#F1EFEA" },
  error: { light: "#C2503F", dark: "#E58F8F" },
  live: { light: "#17814C", dark: "#5CCB8A" },
  "delay-ok-text": { light: "#13693A", dark: "#5CCB8A" },
  "delay-ok-fill": { light: "#DCF2E1", dark: "#1D3027" },
  "delay-minor-text": { light: "#7A5600", dark: "#F2C94C" },
  "delay-minor-fill": { light: "#FBEBB5", dark: "#352F1D" },
  "delay-major-text": { light: "#B3261E", dark: "#FF8576" },
  "delay-major-fill": { light: "#FCDDD8", dark: "#392625" },
  "delay-severe-fill": { light: "#8C1A10", dark: "#B3261E" },
  "on-delay-severe": { light: "#FFFFFF", dark: "#FFFFFF" },
  "map-land": { light: "#F4F4F1", dark: "#23252A" },
  "map-water": { light: "#9DD3EA", dark: "#172131" },
  "map-sea": { light: "#84B9C6", dark: "#090F19" },
  "map-rail": { light: "#9AA0A9", dark: "#4D505A" },
  "map-label": { light: "#5A5D63", dark: "#999795" },
  "map-label-city": { light: "#3C3F44", dark: "#B5B2AD" },
  "map-label-water": { light: "#255A74", dark: "#7A93A9" },
  "map-land-tint": { light: "#EBEBE7", dark: "#282A30" },
  "map-farmland": { light: "#E9F1E0", dark: "#23252A" },
  "map-grass": { light: "#CDEDD6", dark: "#252E2B" },
  "map-park": { light: "#C6EBD0", dark: "#24312C" },
  "map-scrub": { light: "#D6ECD6", dark: "#262E2B" },
  "map-wetland": { light: "#CBE7E2", dark: "#222E33" },
  "map-sand": { light: "#F2EEDC", dark: "#2B2C2C" },
  "map-rock": { light: "#E4E5E2", dark: "#292A2F" },
  "map-wood": { light: "#B6E0C2", dark: "#22302A" },
  "map-urban": { light: "#ECECEF", dark: "#27292F" },
  "map-railway-area": { light: "#E6E7EC", dark: "#292B32" },
  "map-cemetery": { light: "#D3E6D8", dark: "#252F2B" },
  "map-building": { light: "#E2E3E7", dark: "#2D3038" },
  "map-building-outline": { light: "#CACDD4", dark: "#3A3E48" },
  "map-road-path": { light: "#E0E2E6", dark: "#30343A" },
  "map-road-minor-casing": { light: "#E0E2E6", dark: "#2B2D33" },
  "map-road-minor": { light: "#FFFFFF", dark: "#30343A" },
  "map-road-major-casing": { light: "#D3D7DE", dark: "#2B2D33" },
  "map-road-major": { light: "#FFFFFF", dark: "#383B41" },
  "map-road-motorway-casing": { light: "#C3CBD6", dark: "#2B2D33" },
  "map-road-motorway": { light: "#E3E8EF", dark: "#40434A" },
  "map-hillshade-shadow": { light: "#4A5A55", dark: "#000000" },
  "map-hillshade-highlight": { light: "#FFFFFF", dark: "#36393F" },
  "map-mask": { light: "#6E6C66", dark: "#0C0C0D" },
  "map-outline": { light: "#7A766E", dark: "#65676F" },
  "map-boundary-state": { light: "#CFCBC1", dark: "#4A4256" },
  "map-boundary-country": { light: "#7C7870", dark: "#60626A" },
  "map-rail-satellite": { light: "#A7A39B" },
  "map-boundary-satellite": { light: "#8D8A84" },
  "cat-hsr": { light: "#26231E", dark: "#EDE6D6" },
  "cat-ld": { light: "#6A604C", dark: "#B9AF98" },
  "cat-rfast": { light: "#3F83D6", dark: "#9CC5F6" },
  "cat-reg": { light: "#1F5EB0", dark: "#5F97DE" },
  "cat-sbahn": { light: "#17814C", dark: "#5FC08A" },
  "cat-foreign": { light: "#6F6790", dark: "#8F87A8" },
  "delay-ok": { light: "#1F8E78", dark: "#7CC9B4" },
  "delay-minor": { light: "#9E7A00", dark: "#E8D7A0" },
  "delay-major": { light: "#C2503F", dark: "#E58F8F" },
  "delay-severe": { light: "#7A2A5C", dark: "#F678DD" },
} as const satisfies Record<string, ColorToken>;

export type ColorName = keyof typeof COLOR_TOKENS;

export interface TypographyToken {
  readonly family: "Overpass" | "Overpass Mono";
  readonly size: number;
  readonly weight: number;
  readonly lineHeight: number;
  readonly letterSpacing?: string;
}

export const TYPOGRAPHY_TOKENS = {
  display: {
    family: "Overpass Mono",
    size: 38,
    weight: 600,
    lineHeight: 1,
    letterSpacing: "-0.03em",
  },
  headline: {
    family: "Overpass",
    size: 28,
    weight: 800,
    lineHeight: 1.1,
    letterSpacing: "-0.02em",
  },
  wordmark: { family: "Overpass", size: 22, weight: 800, lineHeight: 1, letterSpacing: "-0.02em" },
  title: { family: "Overpass", size: 20, weight: 800, lineHeight: 1.25, letterSpacing: "-0.01em" },
  "body-strong": { family: "Overpass", size: 16, weight: 600, lineHeight: 1.4 },
  body: { family: "Overpass", size: 15, weight: 400, lineHeight: 1.45 },
  label: { family: "Overpass", size: 13, weight: 600, lineHeight: 1.3 },
  caption: { family: "Overpass", size: 12, weight: 400, lineHeight: 1.45 },
  data: {
    family: "Overpass Mono",
    size: 15,
    weight: 600,
    lineHeight: 1.15,
    letterSpacing: "-0.03em",
  },
  "data-small": {
    family: "Overpass Mono",
    size: 12,
    weight: 400,
    lineHeight: 1.3,
    letterSpacing: "-0.03em",
  },
} as const satisfies Record<string, TypographyToken>;

export type TypographyName = keyof typeof TYPOGRAPHY_TOKENS;

export const ROUNDED_TOKENS = {
  thumb: 6,
  field: 12,
  platter: 14,
  card: 20,
  pill: 999,
} as const;

export const SPACING_TOKENS = {
  s1: 4,
  s2: 8,
  s3: 12,
  s4: 16,
  s5: 20,
  s6: 24,
  s7: 32,
  target: 40,
  "target-phone": 44,
} as const;

export type ShadowName = "panel" | "control" | "thumb" | "glass";

export const SHADOW_TOKENS: Readonly<Record<ThemeName, Readonly<Record<ShadowName, string>>>> = {
  dark: {
    panel:
      "inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 1px 2px rgba(0, 0, 0, 0.55), 0 16px 40px rgba(0, 0, 0, 0.45)",
    control:
      "inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 0 0 1px rgba(255, 255, 255, 0.14), 0 1px 2px rgba(0, 0, 0, 0.5), 0 6px 18px rgba(0, 0, 0, 0.35)",
    thumb: "inset 0 1px 0 rgba(255, 255, 255, 0.1), 0 1px 2px rgba(0, 0, 0, 0.45)",
    glass:
      "inset 0 1px 0 rgba(255, 255, 255, 0.18), inset 0 -1px 0 rgba(255, 255, 255, 0.07), 0 0 0 0.5px rgba(0, 0, 0, 0.6), 0 1px 3px rgba(0, 0, 0, 0.35), 0 14px 36px rgba(0, 0, 0, 0.4)",
  },
  light: {
    panel: "0 1px 3px rgba(27, 26, 24, 0.1), 0 14px 34px -8px rgba(27, 26, 24, 0.24)",
    control:
      "0 0 0 1px rgba(27, 26, 24, 0.07), 0 1px 2px rgba(27, 26, 24, 0.12), 0 6px 16px -4px rgba(27, 26, 24, 0.18)",
    thumb:
      "0 0 0 0.5px rgba(27, 26, 24, 0.08), 0 1px 2px rgba(27, 26, 24, 0.16), 0 3px 10px rgba(27, 26, 24, 0.1)",
    glass:
      "inset 0 1px 0 rgba(255, 255, 255, 0.9), inset 0 -1px 0 rgba(255, 255, 255, 0.5), 0 0 0 0.5px rgba(27, 26, 24, 0.16), 0 1px 3px rgba(27, 26, 24, 0.1), 0 14px 34px -8px rgba(27, 26, 24, 0.24)",
  },
};

export type TranslucencyTier = "panel" | "popover" | "glass" | "glass-icon" | "glass-track";

export interface TranslucencyToken {
  readonly base: ColorName;
  readonly alpha: Readonly<Record<ThemeName, number>>;
}

/**
 * The glass material (DESIGN.md, Translucency): each tier is its base colour at an alpha over the
 * map behind it, which the glass filter has blurred, saturated and brought toward the tint first.
 * A tier is drawn this way only where the shell allows glass; everywhere else its base is opaque.
 */
export const TRANSLUCENCY_TOKENS: Readonly<Record<TranslucencyTier, TranslucencyToken>> = {
  panel: { base: "panel-tint", alpha: { light: 0.78, dark: 0.58 } },
  popover: { base: "surface", alpha: { light: 0.75, dark: 0.54 } },
  glass: { base: "glass", alpha: { light: 0.68, dark: 0.56 } },
  "glass-icon": { base: "glass", alpha: { light: 0.5, dark: 0.4 } },
  "glass-track": { base: "glass-track", alpha: { light: 0.64, dark: 0.56 } },
};

export interface GlassFilter {
  readonly blurPx: number;
  readonly saturate: number;
  readonly contrast: number;
  readonly brightness: number;
}

/**
 * What the glass does to the map behind it, in this order: blur, saturate, contrast, brightness.
 * Brightness under 1 keeps a white map pixel from washing out light text in the dark theme;
 * contrast under 1 with brightness over 1 lifts a black one under dark text in the light theme.
 */
export const GLASS_FILTER: Readonly<Record<ThemeName, GlassFilter>> = {
  dark: { blurPx: 24, saturate: 1.8, contrast: 1, brightness: 0.6 },
  light: { blurPx: 24, saturate: 1.8, contrast: 0.8, brightness: 1.15 },
};

export function glassFilterCss(filter: GlassFilter): string {
  return [
    `blur(${filter.blurPx}px)`,
    `saturate(${filter.saturate})`,
    ...(filter.contrast === 1 ? [] : [`contrast(${filter.contrast})`]),
    ...(filter.brightness === 1 ? [] : [`brightness(${filter.brightness})`]),
  ].join(" ");
}

/**
 * The area each map style can put behind a surface that is hardest for its text: the brightest one under the
 * dark theme, the darkest under the light theme, as wide as the blur or wider. Dark and Light take twice the
 * distance from the land that screenshots of the national and regional views measured, Satellite a bright field,
 * Terrain the full relief shadow.
 */
export const MAP_STYLE_WORST_AREA: Readonly<
  Record<
    "dark" | "light" | "satellite" | "terrain",
    { readonly theme: ThemeName; readonly pixel: string }
  >
> = {
  dark: { theme: "dark", pixel: "#808080" },
  satellite: { theme: "dark", pixel: "#B4B4B4" },
  light: { theme: "light", pixel: "#6E6C66" },
  terrain: { theme: "light", pixel: "#4A5A55" },
};

/** The 1 px edge of a glass panel or popover: a light line that takes the colour of what lies behind. */
export const GLASS_EDGE: Readonly<Record<ThemeName, string>> = {
  dark: "rgba(255, 255, 255, 0.1)",
  light: "rgba(255, 255, 255, 0.6)",
};

/**
 * Text colours that change on a glass panel or popover so they keep 4.5:1 over the worst map pixel:
 * the light selection text is 4.9:1 on white and has no room for a tint.
 */
export const GLASS_TEXT: Readonly<Record<"selection-text", Readonly<Record<ThemeName, string>>>> = {
  "selection-text": { dark: "#FFB000", light: "#8A4B00" },
};

export type RingName = "rest" | "hover";

/** The 1 px inset ring of raised controls inside panels (DESIGN.md, Components, polish rules of 2026-12-07). */
export const CONTROL_RING_TOKENS: Readonly<Record<ThemeName, Readonly<Record<RingName, string>>>> =
  {
    dark: { rest: "rgba(255, 255, 255, 0.09)", hover: "rgba(255, 255, 255, 0.16)" },
    light: { rest: "rgba(27, 26, 24, 0.12)", hover: "rgba(27, 26, 24, 0.2)" },
  };

export const MOTION_TOKENS = {
  hoverMs: 150,
  sectionMs: 200,
  panelMs: 200,
  switchMs: 240,
  sheetMs: 260,
  routeDrawMs: 600,
  progressGlideMs: 600,
  easeOut: "cubic-bezier(0.2, 0.7, 0.2, 1)",
} as const;

export const PHONE_MAX_WIDTH = 640;
export const SHEET_PEEK_HEIGHT = 304;
export const SHEET_EXPANDED_INSET = 120;

export const CATEGORY_KEYS = ["hsr", "ld", "night", "rfast", "reg", "sbahn", "foreign"] as const;
export type CategoryKey = (typeof CATEGORY_KEYS)[number];

export const CATEGORY_COLOR_NAMES = {
  hsr: "cat-hsr",
  ld: "cat-ld",
  night: "cat-hsr",
  rfast: "cat-rfast",
  reg: "cat-reg",
  sbahn: "cat-sbahn",
  foreign: "cat-foreign",
} as const satisfies Record<CategoryKey, ColorName>;

export const FOREIGN_OPACITY = 0.7;

export const DELAY_KEYS = ["ok", "minor", "major", "severe"] as const;
export type DelayKey = (typeof DELAY_KEYS)[number];

export interface DelayPillColors {
  /** The class colour as text and dot outside a pill; absent where the class is always a filled pill. */
  readonly text?: ColorName;
  readonly fill: ColorName;
  readonly onFill: ColorName;
}

/**
 * Interface colours of the delay classes (cards, boards, journeys), apart from the map marks:
 * a class is shown as colour, dot and number together, never by colour alone; 15 or more is always
 * the filled pill, so its fill is a second channel beside hue. The classes
 * follow `apps/web/src/modes/delay.ts` (under 3, 3 to 5, 6 to 14, 15 or more minutes).
 */
export const DELAY_PILL_COLORS: Readonly<Record<DelayKey, DelayPillColors>> = {
  ok: { text: "delay-ok-text", fill: "delay-ok-fill", onFill: "delay-ok-text" },
  minor: { text: "delay-minor-text", fill: "delay-minor-fill", onFill: "delay-minor-text" },
  major: { text: "delay-major-text", fill: "delay-major-fill", onFill: "delay-major-text" },
  severe: { fill: "delay-severe-fill", onFill: "on-delay-severe" },
};

export function colorValue(name: ColorName, theme: ThemeName): string {
  const token: ColorToken = COLOR_TOKENS[name];
  return theme === "dark" ? (token.dark ?? token.light) : token.light;
}

export function categoryColor(theme: ThemeName, category: CategoryKey): string {
  return colorValue(CATEGORY_COLOR_NAMES[category], theme);
}
