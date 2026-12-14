import { contrastRatio } from "@gerlines/ui";
import type { Palette, Rgb } from "../motion/frame.ts";
import { colorValue, type ThemeName, trainPalette } from "../theme/tokens.ts";

/** The dark rim around every badge: it holds the edge on light ground, imagery and pale fills. */
export const BADGE_RIM = colorValue("ink", "light");
/** The light keyline inside the rim: it holds the edge on dark ground and between dark fills. */
export const BADGE_KEYLINE = colorValue("on-ink", "light");
export const BADGE_INK_LIGHT = colorValue("on-ink", "light");
export const BADGE_INK_DARK = colorValue("on-ink", "dark");

export const BADGE_RIM_PX = 1;
export const BADGE_KEYLINE_PX = 1;
/** The keyline of the selected train's badge, in the selection colour. */
export const BADGE_SELECTED_KEYLINE_PX = 2;
/** Clear space between the train's mark (or its roof) and the badge's lower edge. */
export const BADGE_GAP_PX = 3;
/** Height above the rails where a badge over a train drawn as cars stands: the roof (about 4.3 m) and a little air. */
export const BADGE_ROOF_M = 4.9;

const TEXT_PX_STOPS: readonly (readonly [number, number])[] = [
  [10.5, 10],
  [13, 11.5],
  [16, 13],
  [19, 15],
  [21, 17],
];

/** The badge's text size for a zoom: grows with the map in one continuous line, so it never steps. */
export function badgeTextPx(zoom: number): number {
  const first = TEXT_PX_STOPS[0] as readonly [number, number];
  const last = TEXT_PX_STOPS[TEXT_PX_STOPS.length - 1] as readonly [number, number];
  if (zoom <= first[0]) return first[1];
  if (zoom >= last[0]) return last[1];
  for (let i = 1; i < TEXT_PX_STOPS.length; i++) {
    const [z1, v1] = TEXT_PX_STOPS[i] as readonly [number, number];
    const [z0, v0] = TEXT_PX_STOPS[i - 1] as readonly [number, number];
    if (zoom <= z1) return v0 + ((v1 - v0) * (zoom - z0)) / (z1 - z0);
  }
  return last[1];
}

export interface BadgeBox {
  /** Padding left, top, right, bottom in pixels: Overpass sits high in its box, so the top gets a little less. */
  readonly padding: readonly [number, number, number, number];
  readonly radius: number;
  readonly height: number;
}

/** Padding, corner radius and height of a badge whose text is `textPx` tall. */
export function badgeBox(textPx: number): BadgeBox {
  const side = Math.round(textPx * 0.45 * 10) / 10;
  const top = Math.round(textPx * 0.16 * 10) / 10;
  const bottom = Math.round(textPx * 0.24 * 10) / 10;
  const height = textPx + top + bottom;
  return { padding: [side, top, side, bottom], radius: Math.round(height * 0.3 * 10) / 10, height };
}

const keyOf = (rgb: Rgb | readonly number[]): number =>
  ((rgb[0] as number) << 16) | ((rgb[1] as number) << 8) | (rgb[2] as number);

function paletteColours(palette: Palette): Rgb[] {
  return [
    ...Object.values(palette.fill),
    ...Object.values(palette.delay ?? {}),
    ...Object.values(palette.operator ?? {}),
  ];
}

/**
 * Each colour of the dark map's train palette and its sibling of the light map, the deeper tone of the same class. A badge is
 * a sign with its own rim and keyline, so it does not need the lighter tone the dark map gives a mark for contrast on dark
 * land: it takes the light map's, the colour of the line on a station sign (S-Bahn green with white digits).
 */
function signTones(): ReadonlyMap<number, Rgb> {
  const dark = paletteColours(trainPalette("dark"));
  const light = paletteColours(trainPalette("light"));
  const tones = new Map<number, Rgb>();
  dark.forEach((colour, index) => {
    tones.set(keyOf(colour), light[index] as Rgb);
  });
  return tones;
}

let tones: ReadonlyMap<number, Rgb> | undefined;

/** The badge fill for a train drawn in `rgb` on a map of `theme`: the sign tone of its colour class. */
export function badgeFill(rgb: readonly number[], theme: ThemeName): Rgb {
  const own: Rgb = [rgb[0] as number, rgb[1] as number, rgb[2] as number];
  if (theme === "light") return own;
  tones ??= signTones();
  return tones.get(keyOf(own)) ?? own;
}

const hexOf = (rgb: Rgb): string => `#${rgb.map((v) => v.toString(16).padStart(2, "0")).join("")}`;

const inks = new Map<number, Rgb>();
const INK_LIGHT: Rgb = [255, 255, 255];

/** White or the near black of the dark surface on a fill, whichever reads better. */
export function badgeInk(fill: Rgb): Rgb {
  const key = keyOf(fill);
  const known = inks.get(key);
  if (known) return known;
  const hex = hexOf(fill);
  const ink =
    contrastRatio(BADGE_INK_LIGHT, hex) >= contrastRatio(BADGE_INK_DARK, hex)
      ? BADGE_INK_LIGHT
      : BADGE_INK_DARK;
  const rgb = ink === BADGE_INK_LIGHT ? INK_LIGHT : hexRgb(ink);
  inks.set(key, rgb);
  return rgb;
}

function hexRgb(hex: string): Rgb {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

/** How well a badge's edge stands off a ground colour: the better of its rim and its keyline. */
export function edgeContrast(ground: string): number {
  return Math.max(contrastRatio(BADGE_RIM, ground), contrastRatio(BADGE_KEYLINE, ground));
}

/** Every fill a badge can take on a map of `theme`. */
export function badgeFills(theme: ThemeName): Rgb[] {
  return paletteColours(trainPalette(theme)).map((colour) => badgeFill(colour, theme));
}

export { hexOf as badgeHex, hexRgb as badgeRgb };
