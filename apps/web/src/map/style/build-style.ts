import type { LayerSpecification, SourceSpecification, StyleSpecification } from "maplibre-gl";
import { EMPTY_POINTS, type PointCollection } from "../geo-base.ts";
import { expandBox, GERMANY_BOX, HARD_MARGIN_KM } from "../soft-bounds.ts";
import { type Json, LAST_ZOOM, layer, linearRamp } from "./layer-kit.ts";
import {
  focusOutlineLayers,
  landLabelLayers,
  maskLayers,
  neighbourLabelLayers,
  outlineLayers,
} from "./layers-geo.ts";
import {
  BUILDING_EXTRUSION_LAYER_ID,
  BUILDING_EXTRUSION_ZOOM,
  boundaryLayers,
  buildingExtrusionLayer,
  detailLayers,
  landLayers,
  lineLabelLayers,
  placeLayers,
  railwayLayers,
  roadLayers,
} from "./layers-vector.ts";
import { isLandCode, type LandCode, type MapStyleKind } from "./map-styles.ts";
import { baseRailsFor, type MapOverlay, quietMotorways } from "./overlay.ts";
import {
  hillshadePalette,
  type MapPalette,
  mapPalette,
  reliefPalette,
  SATELLITE_TREATMENT,
  TERRAIN_EXAGGERATION,
} from "./palette.ts";

export { BUILDING_EXTRUSION_LAYER_ID, BUILDING_EXTRUSION_ZOOM };
export const TRAIN_ANCHOR_LAYER_ID = "trains-anchor";
export const TERRAIN_SOURCE_ID = "terrain-dem";

export const TILES_URL = "https://tiles.openfreemap.org/planet";
export const GLYPHS_URL = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";
export const SATELLITE_TILES_URL = "https://tiles.versatiles.org/tiles/satellite/{z}/{x}/{y}";
export const SATELLITE_MAX_ZOOM = 17;
export const SATELLITE_BASE_MAX_ZOOM = 12;
export const SATELLITE_DETAIL_BOUNDS: [number, number, number, number] = [-1, 43, 15.1, 59];
export const DEM_TILES_URL = "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp";
export const DEM_MAX_ZOOM = 12;
const HARD_BOX = expandBox(GERMANY_BOX, HARD_MARGIN_KM);
/**
 * West, south, east, north of the elevation tiles asked for: the area the camera may reach, so the relief never ends where the
 * reader can look. Mapterhorn has no tile over the open sea; the ones in this area fail as a request and draw flat.
 */
export const DEM_BOUNDS: [number, number, number, number] = [
  HARD_BOX.west,
  HARD_BOX.south,
  HARD_BOX.east,
  HARD_BOX.north,
];
/** The faint relief of Light and Dark has faded to nothing here and is not drawn beyond. */
export const RELIEF_FADED_ZOOM = 12;
/**
 * Terrain's relief and the faint one of Light and Dark are separate layers: under one id a style switch kept the zoom
 * range of the first, since MapLibre applies no bound the diff leaves undefined, and Terrain lost its shading past 12.
 */
export const RELIEF_LAYER_ID = "hillshade";
export const FAINT_RELIEF_LAYER_ID = "hillshade-faint";

export type GeoCollection = GeoJSON.FeatureCollection;

export interface GeoData {
  readonly mask?: GeoCollection;
  readonly outline?: GeoCollection;
  readonly neighbours?: GeoCollection;
  readonly laender?: GeoCollection;
  readonly landMasks?: Readonly<Partial<Record<LandCode, GeoCollection>>>;
}

export interface StyleOptions {
  readonly style: MapStyleKind;
  readonly assetBaseUrl: string;
  readonly labelLanguage: string;
  readonly focus?: LandCode | null;
  readonly terrain3d?: boolean;
  readonly buildings?: boolean;
  /** Beginnings of place names the base map leaves out, for a view that writes those names itself. */
  readonly quietPlaces?: readonly string[];
  /** The place points a station label names already (a filter), left out. */
  readonly namedPlaces?: Json | null;
  readonly landLabels?: PointCollection;
  readonly geo?: GeoData;
  /**
   * The hillshade (opt in): the faint relief of Light and Dark, Terrain's stronger one. Off by default, since MapLibre
   * fires `load` only once every source has settled and the elevation tiles must not hold the trains back; `MapLook`
   * turns it on once the map has loaded. Terrain's 3D elevation source does not depend on it.
   */
  readonly relief?: boolean;
  /** What the switchable map layers (apps/web/src/layers) add to the base map. */
  readonly overlay?: MapOverlay;
}

export function drawsRelief(options: Pick<StyleOptions, "style" | "relief">): boolean {
  return options.style !== "satellite" && options.relief === true;
}

/**
 * MapLibre's default light (intensity 0.5) shades the walls to about 60 % of the building token,
 * darker than the labels and the rails; at 0.22 the shaded wall of #E3E0D8 stays above #B0ADA6
 * and the roof keeps the token. Every style names it, since MapLibre keeps the old light when a style switch leaves
 * it out; only the extruded buildings are lit.
 */
export const BUILDING_LIGHT_INTENSITY = 0.22;

/** Buildings stand up only on the relief: Dark and Light cannot tilt, so extruded walls would only recolour them. */
export function extrudesBuildings(
  options: Pick<StyleOptions, "style" | "terrain3d" | "buildings">,
): boolean {
  return options.style === "terrain" && options.terrain3d === true && options.buildings === true;
}

export function focusOf(options: Pick<StyleOptions, "focus">): LandCode | null {
  return isLandCode(options.focus) ? options.focus : null;
}

function demSource(): SourceSpecification {
  return {
    type: "raster-dem",
    tiles: [DEM_TILES_URL],
    tileSize: 512,
    maxzoom: DEM_MAX_ZOOM,
    bounds: DEM_BOUNDS,
    encoding: "terrarium",
  };
}

function satelliteSource(maxzoom: number, detail: boolean): SourceSpecification {
  return {
    type: "raster",
    tiles: [SATELLITE_TILES_URL],
    tileSize: 512,
    maxzoom,
    ...(detail ? { minzoom: SATELLITE_BASE_MAX_ZOOM + 1, bounds: SATELLITE_DETAIL_BOUNDS } : {}),
  };
}

function sources(options: StyleOptions, origin: string): Record<string, SourceSpecification> {
  const focus = focusOf(options);
  const geo = options.geo ?? {};
  const url = (path: string) => `${origin}/geo/${path}`;
  const data = (held: GeoCollection | undefined, path: string) => held ?? url(path);
  const result: Record<string, SourceSpecification> = {
    openmaptiles: { type: "vector", url: TILES_URL },
    mask: {
      type: "geojson",
      data:
        focus === null
          ? data(geo.mask, "germany-mask.geojson")
          : data(geo.landMasks?.[focus], `laender-masks/${focus}.geojson`),
      ...(focus === null ? {} : { tolerance: 0 }),
    },
    outline: { type: "geojson", data: data(geo.outline, "germany-outline.geojson") },
    "laender-labels": {
      type: "geojson",
      data: (options.landLabels ?? EMPTY_POINTS) as unknown as GeoCollection,
    },
    neighbours: { type: "geojson", data: data(geo.neighbours, "neighbours.geojson") },
  };
  if (focus !== null) {
    result.laender = { type: "geojson", data: data(geo.laender, "laender.geojson"), tolerance: 0 };
  }
  if (options.style === "satellite") {
    result["satellite-base"] = satelliteSource(SATELLITE_BASE_MAX_ZOOM, false);
    result.satellite = satelliteSource(SATELLITE_MAX_ZOOM, true);
  }
  if (drawsRelief(options)) {
    result.hillshade = demSource();
  }
  if (options.style === "terrain") {
    result[TERRAIN_SOURCE_ID] = demSource();
  }
  return result;
}

function imageryLayer(id: string): LayerSpecification {
  return layer({
    id,
    type: "raster",
    source: id,
    paint: {
      "raster-brightness-max": SATELLITE_TREATMENT.brightnessMax,
      "raster-saturation": SATELLITE_TREATMENT.saturation,
      "raster-contrast": SATELLITE_TREATMENT.contrast,
      "raster-fade-duration": 0,
    },
  });
}

function groundLayers(
  style: MapStyleKind,
  p: MapPalette,
  extrudeBuildings: boolean,
  relief: boolean,
): LayerSpecification[] {
  const background = layer({
    id: "background",
    type: "background",
    paint: { "background-color": p.land },
  });
  const extrusion = extrudeBuildings ? [buildingExtrusionLayer(p)] : [];
  if (style === "satellite") {
    return [background, imageryLayer("satellite-base"), imageryLayer("satellite")];
  }
  return [
    background,
    ...landLayers(p),
    ...(relief ? [hillshadeLayer(style)] : []),
    ...detailLayers(p),
    ...roadLayers(p),
    ...extrusion,
  ];
}

/**
 * Terrain shades the relief from one light fixed to the screen that lights flat ground to the middle, so plains keep
 * their colour, slopes darken or brighten and a hill reads against the land behind it at every zoom and bearing (no
 * accent: it greyed every steep face alike). Light and Dark carry a faint relief
 * (decision B13) that fades out by zoom 12: past it the elevation tiles are only magnified, and in a city the
 * shading under streets and buildings reads as dirt rather than ground.
 */
function hillshadeLayer(style: MapStyleKind): LayerSpecification {
  const faint = reliefPalette(style);
  if (faint !== null) {
    const stops = faint.exaggeration.flat();
    return layer({
      id: FAINT_RELIEF_LAYER_ID,
      type: "hillshade",
      source: "hillshade",
      maxzoom: RELIEF_FADED_ZOOM,
      paint: {
        "hillshade-shadow-color": faint.shadow,
        "hillshade-highlight-color": faint.highlight,
        "hillshade-accent-color": faint.accent,
        "hillshade-exaggeration": linearRamp(...stops),
        "hillshade-illumination-anchor": "map",
      },
    });
  }
  const shade = hillshadePalette(style);
  return layer({
    id: RELIEF_LAYER_ID,
    type: "hillshade",
    source: "hillshade",
    paint: {
      "hillshade-method": "basic",
      "hillshade-illumination-anchor": "viewport",
      "hillshade-illumination-direction": shade.direction,
      "hillshade-illumination-altitude": shade.altitude,
      "hillshade-shadow-color": shade.shadow,
      "hillshade-highlight-color": shade.highlight,
      "hillshade-exaggeration": linearRamp(...shade.exaggeration.flat()),
    },
  });
}

/**
 * Every layer names both zoom bounds. A style change is a MapLibre diff, which sends `setLayerZoomRange` with the bounds
 * of the next style, and MapLibre applies no bound that is left out: a layer id two looks share would keep the range of
 * the first.
 */
function withZoomRange(entry: LayerSpecification): LayerSpecification {
  return layer({ ...entry, minzoom: entry.minzoom ?? 0, maxzoom: entry.maxzoom ?? LAST_ZOOM });
}

export function buildStyle(options: StyleOptions): StyleSpecification {
  const { style, labelLanguage } = options;
  const focus = focusOf(options);
  const palette = mapPalette(style);
  const origin = options.assetBaseUrl.replace(/\/+$/, "");
  const satellite = style === "satellite";
  const overlay = options.overlay;
  const spec: StyleSpecification = {
    version: 8,
    name: `GerLines Fahrplan ${style}`,
    glyphs: GLYPHS_URL,
    sources: { ...sources(options, origin), ...overlay?.sources },
    layers: [
      ...quietMotorways(
        groundLayers(style, palette, extrudesBuildings(options), drawsRelief(options)),
        overlay?.motorwaysFrom,
      ),
      ...maskLayers(palette, focus, style === "terrain" && options.terrain3d === true),
      ...(overlay?.areas ?? []),
      ...baseRailsFor(
        railwayLayers(palette, !satellite, style === "terrain" && options.terrain3d === true),
        overlay?.baseRails,
      ),
      ...(overlay?.underTrains ?? []),
      layer({ id: TRAIN_ANCHOR_LAYER_ID, type: "background", paint: { "background-opacity": 0 } }),
      ...boundaryLayers(palette).filter((entry) => !(focus && entry.id === "boundary_state")),
      ...outlineLayers(palette, focus),
      ...focusOutlineLayers(palette, focus),
      ...quietMotorways(lineLabelLayers(palette, labelLanguage), overlay?.motorwaysFrom),
      ...landLabelLayers(palette, labelLanguage),
      ...(overlay?.labels ?? []),
      ...placeLayers(palette, labelLanguage, options.quietPlaces, options.namedPlaces ?? null),
      ...(overlay?.topLabels ?? []),
      ...neighbourLabelLayers(palette, labelLanguage),
    ].map(withZoomRange),
  };
  spec.light = { intensity: BUILDING_LIGHT_INTENSITY };
  if (style === "terrain" && options.terrain3d) {
    spec.terrain = { source: TERRAIN_SOURCE_ID, exaggeration: TERRAIN_EXAGGERATION };
  }
  return spec;
}
