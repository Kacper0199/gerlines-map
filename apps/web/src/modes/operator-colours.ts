import type { ThemeName } from "@gerlines/ui/tokens";
import type { OperatorGroup } from "./operator-groups.ts";

/**
 * The colour of each operator group on the dark and the light map. The five hues pass the
 * any-pair check for map dots (any two trains can sit side by side), in both themes, with no amber, which is the selection; the floors are in the test. Since the L1 and D1
 * basemaps (WP-14.6) every group keeps 3:1 against each dark ground fill (the dark buildings excepted:
 * Transdev and Unknown 2.93 and 2.94 there) and 3.85:1 against the white ring of the light map, which
 * lifted the dark hues within their own hue and darkened light Netinera and Transdev a step. Deutsche
 * Bahn, most of the trains, is the quiet ivory and charcoal of the high speed mark. Other and Unknown
 * are neutrals that also draw as smaller dots, so colour is not their only channel. The colours encode
 * groups and are not brand colours.
 */
export const OPERATOR_COLOURS: Readonly<
  Record<OperatorGroup, { readonly dark: string; readonly light: string }>
> = {
  db: { dark: "#EDE6D6", light: "#26231E" },
  transdev: { dark: "#B16309", light: "#B3703A" },
  netinera: { dark: "#3D9AEA", light: "#1484D7" },
  kvvh: { dark: "#7C5FF5", light: "#482AB4" },
  hlb: { dark: "#D65FB6", light: "#DA419C" },
  sweg: { dark: "#88A155", light: "#465C00" },
  other: { dark: "#B5B7BA", light: "#46484A" },
  unknown: { dark: "#827378", light: "#79635F" },
};

/** Other and Unknown draw this much smaller than the named groups, as a second channel beside their colour. */
export const NEUTRAL_GROUP_SIZE = 0.8;

export function hasNeutralMark(group: OperatorGroup): boolean {
  return group === "other" || group === "unknown";
}

export function operatorColour(group: OperatorGroup, theme: ThemeName): string {
  return OPERATOR_COLOURS[group][theme];
}

/** The colour as a CSS value that follows the page's colour scheme, for a legend swatch. */
export function operatorColourCss(group: OperatorGroup): string {
  const { light, dark } = OPERATOR_COLOURS[group];
  return `light-dark(${light}, ${dark})`;
}
