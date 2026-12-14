import type { ThemeName } from "../../theme/tokens.ts";
import type { MapStyleKind } from "../style/map-styles.ts";

/** Colours of the switchable map layers. Proposed as tokens for DESIGN.md; until then they live here. */
export const RAIL_NETWORK_COLOUR: Readonly<Record<MapStyleKind, string>> = {
  dark: "#7C8396",
  light: "#7B8494",
  terrain: "#5A5D63",
  satellite: "#C9C5BC",
};

/** Official warning levels, minor to extreme: the line, and the word on the map. Fills are the same hue, thin. */
export const WARNING_COLOURS: Readonly<
  Record<ThemeName, readonly [string, string, string, string]>
> = {
  dark: ["#E3C94A", "#F08A4B", "#F0606A", "#B98AF0"],
  light: ["#8A6D00", "#B8500F", "#C22B38", "#7A3FC4"],
};

/** Works on the track (solid line) and disruptions (dashed line): the dash tells them apart without the colour. */
export const WORKS_COLOURS: Readonly<
  Record<ThemeName, { readonly works: string; readonly disruption: string }>
> = {
  dark: { works: "#4FC3D0", disruption: "#F2F3F5" },
  light: { works: "#0B7285", disruption: "#1B1E25" },
};
