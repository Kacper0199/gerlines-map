import { colorValue, hexToRgb, type ThemeName } from "../../theme/tokens.ts";
import { type MapStyleKind, themeForStyle } from "./map-styles.ts";

/** Fills of the land cover and land use classes; `farmland` is null where it is drawn as land. */
export interface GroundPalette {
  readonly farmland: string | null;
  readonly grass: string;
  readonly park: string;
  readonly scrub: string;
  readonly wetland: string;
  readonly sand: string;
  readonly rock: string;
  readonly wood: string;
  readonly urban: string;
  readonly railwayArea: string;
  readonly cemetery: string;
}

export interface ReliefPalette {
  readonly shadow: string;
  readonly highlight: string;
  readonly accent: string;
  /** Zoom and exaggeration stops; the last stop is 0, so the relief has faded out where the layer ends. */
  readonly exaggeration: readonly (readonly [number, number])[];
}

export interface MapPalette {
  readonly land: string;
  readonly water: string;
  /** The ocean as it shows through the mask (the ocean lies outside Germany): the `map-sea` token. */
  readonly sea: string | null;
  /** The ocean fill drawn under the mask, so that it shows as `sea`. */
  readonly seaGround: string | null;
  readonly rail: string;
  /** The two rails of a track seen close: the rail colour, a step towards the labels on Dark, where it was faint. */
  readonly railClose: string;
  /** The ballast under the rails close in, between the railway area and the rails. */
  readonly railBed: string;
  readonly label: string;
  readonly labelCity: string;
  readonly labelWater: string;
  readonly halo: string;
  readonly landTint: string;
  readonly ground: GroundPalette;
  readonly building: string;
  readonly buildingOutline: string;
  readonly roadPath: string;
  readonly roadMinorCasing: string;
  readonly roadMinor: string;
  readonly roadMajorCasing: string;
  readonly roadMajor: string;
  readonly roadMotorwayCasing: string;
  readonly roadMotorway: string;
  readonly mask: string;
  readonly maskOpacity: number;
  readonly outline: string;
  readonly germanyOutline: string;
  readonly neighbourLineOpacity: number;
  readonly focusOutline: string;
  readonly boundaryState: string;
  readonly boundaryCountry: string;
}

export interface SatelliteTreatment {
  readonly brightnessMax: number;
  readonly saturation: number;
  readonly contrast: number;
}

export interface HillshadePalette {
  /** Degrees clockwise from the top of the screen. */
  readonly direction: number;
  /** Degrees above the horizon; at 30 level ground is lit to exactly the middle and keeps its own colour. */
  readonly altitude: number;
  readonly shadow: string;
  readonly highlight: string;
  /** Zoom and exaggeration stops. */
  readonly exaggeration: readonly (readonly [number, number])[];
}

interface Basemap {
  readonly land: string;
  readonly water: string;
  readonly seaGround: string;
  readonly rail: string;
  readonly railClose: string;
  readonly railBed: string;
  readonly label: string;
  readonly labelCity: string;
  readonly labelWater: string;
  readonly landTint: string;
  readonly ground: GroundPalette;
  readonly building: string;
  readonly buildingOutline: string;
  readonly roadPath: string;
  readonly roadMinorCasing: string;
  readonly roadMinor: string;
  readonly roadMajorCasing: string;
  readonly roadMajor: string;
  readonly roadMotorwayCasing: string;
  readonly roadMotorway: string;
  readonly relief: ReliefPalette;
}

/** How much of the railway area's colour the ballast keeps; the rest is the rails'. */
const RAIL_BED_AREA_SHARE: Readonly<Record<ThemeName, number>> = { light: 0.6, dark: 0.55 };
/** How far the rails seen close go from the rail colour towards the label colour: 1 px lines need more than the 3 px one. */
const RAIL_CLOSE_LABEL_SHARE: Readonly<Record<ThemeName, number>> = { light: 0, dark: 0.55 };

const MASK_OPACITY: Readonly<Record<MapStyleKind, number>> = {
  dark: 0.55,
  light: 0.34,
  satellite: 0.62,
  terrain: 0.34,
};

/** Faint relief strength by zoom (decision B13); it has faded out at 12, where the layer ends. */
const RELIEF_EXAGGERATION: Readonly<Record<ThemeName, readonly (readonly [number, number])[]>> = {
  light: [
    [5, 0.28],
    [8, 0.2],
    [10, 0.1],
    [12, 0],
  ],
  dark: [
    [5, 0.3],
    [9, 0.2],
    [11, 0.1],
    [12, 0],
  ],
};

export const SATELLITE_TREATMENT: SatelliteTreatment = {
  brightnessMax: 0.62,
  saturation: -0.35,
  contrast: 0.08,
};

export const TERRAIN_EXAGGERATION = 1.5;

export function underMask(ground: string, mask: string, opacity: number): string {
  const [seen, cover] = [hexToRgb(ground), hexToRgb(mask)];
  const channels = seen.map((value, at) =>
    Math.round(value * (1 - opacity) + (cover[at] as number) * opacity)
      .toString(16)
      .padStart(2, "0"),
  );
  return `#${channels.join("").toUpperCase()}`;
}

/** The fill that, under the mask, shows as `seen`. */
function beneathMask(seen: string, mask: string, opacity: number): string {
  const [target, cover] = [hexToRgb(seen), hexToRgb(mask)];
  const channels = target.map((value, at) => {
    const base = (value - opacity * (cover[at] as number)) / (1 - opacity);
    return Math.min(255, Math.max(0, Math.round(base)))
      .toString(16)
      .padStart(2, "0");
  });
  return `#${channels.join("").toUpperCase()}`;
}

/**
 * The basemap of a theme, read from the `map-*` tokens: L1 Fresh in Light (decision B10) and the D1 geography on the
 * lifted land in Dark (decision B12). Dark draws farmland as land, which its token says by equalling `map-land`.
 */
function basemapOf(theme: ThemeName): Basemap {
  const color = (name: Parameters<typeof colorValue>[0]) => colorValue(name, theme);
  const land = color("map-land");
  const farmland = color("map-farmland");
  const shadow = color("map-hillshade-shadow");
  return {
    land,
    water: color("map-water"),
    seaGround: beneathMask(color("map-sea"), color("map-mask"), MASK_OPACITY[theme]),
    rail: color("map-rail"),
    railClose: underMask(color("map-rail"), color("map-label"), RAIL_CLOSE_LABEL_SHARE[theme]),
    railBed: underMask(color("map-rail"), color("map-railway-area"), RAIL_BED_AREA_SHARE[theme]),
    label: color("map-label"),
    labelCity: color("map-label-city"),
    labelWater: color("map-label-water"),
    landTint: color("map-land-tint"),
    ground: {
      farmland: farmland === land ? null : farmland,
      grass: color("map-grass"),
      park: color("map-park"),
      scrub: color("map-scrub"),
      wetland: color("map-wetland"),
      sand: color("map-sand"),
      rock: color("map-rock"),
      wood: color("map-wood"),
      urban: color("map-urban"),
      railwayArea: color("map-railway-area"),
      cemetery: color("map-cemetery"),
    },
    building: color("map-building"),
    buildingOutline: color("map-building-outline"),
    roadPath: color("map-road-path"),
    roadMinorCasing: color("map-road-minor-casing"),
    roadMinor: color("map-road-minor"),
    roadMajorCasing: color("map-road-major-casing"),
    roadMajor: color("map-road-major"),
    roadMotorwayCasing: color("map-road-motorway-casing"),
    roadMotorway: color("map-road-motorway"),
    relief: {
      shadow,
      highlight: color("map-hillshade-highlight"),
      accent: shadow,
      exaggeration: RELIEF_EXAGGERATION[theme],
    },
  };
}

export const BASEMAP: Readonly<Record<ThemeName, Basemap>> = {
  light: basemapOf("light"),
  dark: basemapOf("dark"),
};

export function mapPalette(style: MapStyleKind): MapPalette {
  const theme: ThemeName = themeForStyle(style);
  const color = (name: Parameters<typeof colorValue>[0]) => colorValue(name, theme);
  const base = BASEMAP[theme];
  const shared = {
    mask: color("map-mask"),
    maskOpacity: MASK_OPACITY[style],
    outline: color("map-outline"),
    focusOutline: color("ink"),
  };
  if (style === "satellite") {
    return {
      ...base,
      ...shared,
      sea: null,
      seaGround: null,
      rail: color("map-rail-satellite"),
      railClose: color("map-rail-satellite"),
      label: color("map-label-city"),
      labelCity: color("ink-muted"),
      labelWater: color("map-label-water"),
      halo: base.land,
      germanyOutline: color("map-rail-satellite"),
      neighbourLineOpacity: 0.7,
      boundaryState: color("map-outline"),
      boundaryCountry: color("map-boundary-satellite"),
    };
  }
  return {
    ...base,
    ...shared,
    sea: color("map-sea"),
    seaGround: beneathMask(color("map-sea"), shared.mask, shared.maskOpacity),
    halo: base.land,
    germanyOutline: shared.outline,
    neighbourLineOpacity: 1,
    boundaryState: color("map-boundary-state"),
    boundaryCountry: color("map-boundary-country"),
  };
}

/** The faint relief of Light and Dark; Terrain draws its own stronger hillshade, Satellite none. */
export function reliefPalette(style: MapStyleKind): ReliefPalette | null {
  return style === "light" || style === "dark" ? BASEMAP[style].relief : null;
}

function translucent(hex: string, alpha: number): string {
  const [red, green, blue] = hexToRgb(hex);
  return `rgba(${red},${green},${blue},${alpha})`;
}

/**
 * One light from the top left of the screen, fixed to the screen: the faces turned from it darken whatever the bearing,
 * so a ridge stands out from the land behind it. A second, weaker light from the left spread the same shadow over more
 * faces and flattened them (measured side by side), so there is one.
 */
const TERRAIN_LIGHT_DIRECTION = 315;
const LEVEL_GROUND_ALTITUDE = 30;
const TERRAIN_SHADOW_ALPHA = 0.42;
const TERRAIN_HIGHLIGHT_ALPHA = 0.4;
/**
 * The elevation tiles end at zoom 12 and MapLibre steepens their slopes less the closer the tile, so the relief gains
 * strength towards zoom 15, where a single hill fills the view.
 */
const TERRAIN_SHADE_EXAGGERATION: readonly (readonly [number, number])[] = [
  [6, 0.7],
  [12, 0.8],
  [15, 0.9],
];

/** Terrain's relief in the hillshade tokens of its theme. */
export function hillshadePalette(style: MapStyleKind): HillshadePalette {
  const theme = themeForStyle(style);
  return {
    direction: TERRAIN_LIGHT_DIRECTION,
    altitude: LEVEL_GROUND_ALTITUDE,
    shadow: translucent(colorValue("map-hillshade-shadow", theme), TERRAIN_SHADOW_ALPHA),
    highlight: translucent(colorValue("map-hillshade-highlight", theme), TERRAIN_HIGHLIGHT_ALPHA),
    exaggeration: TERRAIN_SHADE_EXAGGERATION,
  };
}
