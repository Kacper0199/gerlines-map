import type { MapStation, StationTier } from "@gerlines/schema/map-data";
import type { LayerSpecification, SourceSpecification } from "maplibre-gl";
import { colorValue } from "../../theme/tokens.ts";
import { FONT_REGULAR, type Json, layer, linearRamp, symbolLayer } from "../style/layer-kit.ts";
import { type MapStyleKind, themeForStyle } from "../style/map-styles.ts";
import { mapPalette } from "../style/palette.ts";

export type StationCollections = Readonly<Partial<Record<StationTier, GeoJSON.FeatureCollection>>>;

export interface StationProperties {
  readonly id: string;
  readonly name: string;
  readonly z: number;
  readonly trains: number;
}

/** Zoom at which the stations of a tier are fetched, a little before their first marks appear. */
export const STATION_LOAD_ZOOM: Readonly<Record<StationTier, number>> = { 1: 0, 2: 7, 3: 8, 4: 9 };
const MARK_FROM_ZOOM: Readonly<Record<StationTier, number>> = { 1: 4, 2: 8, 3: 9, 4: 10 };
export const LABEL_FROM_ZOOM: Readonly<Record<StationTier, number>> = {
  1: 8.5,
  2: 10,
  3: 11,
  4: 12,
};
/** From here the names of main stations are placed before the names of places, which fade out closer in. */
const MAIN_FIRST_ZOOM = 11;
/** The names of the main stations from `MAIN_FIRST_ZOOM`: they draw above the train badges, so a pile never covers one. */
export const MAIN_STATION_NAMES_LAYER_ID = "stations-1-name-close";
const FONT_BOLD = ["Noto Sans Bold"];
const TIERS: readonly StationTier[] = [4, 3, 2, 1];

const hovered: Json = ["boolean", ["feature-state", "hover"], false];
const HOVER_SCALE = 1.4;

/** A radius by zoom that grows under the pointer. */
function growing(...stops: number[]): Json {
  return linearRamp(
    ...stops.map((value, at) =>
      at % 2 === 0
        ? value
        : ([
            "case",
            hovered,
            Math.round(value * HOVER_SCALE * 10) / 10,
            value,
          ] as unknown as number),
    ),
  );
}

interface Mark {
  readonly radius: Json;
  readonly ring: Json;
}

const MARKS: Readonly<Record<StationTier, Mark>> = {
  1: {
    radius: growing(4, 1.8, 7, 2.6, 9, 4, 12, 5.5, 15, 8),
    ring: linearRamp(4, 1, 7, 1.4, 9, 2, 12, 2.8, 15, 3.5),
  },
  2: {
    radius: growing(8, 1.8, 10, 3, 12, 4.2, 15, 6.5),
    ring: linearRamp(8, 1, 10, 1.5, 12, 2, 15, 2.8),
  },
  3: {
    radius: growing(9, 1.2, 11, 2.2, 13, 3.4, 15, 5),
    ring: linearRamp(9, 0, 10.9, 0, 12, 1.4, 15, 2.2),
  },
  4: {
    radius: growing(10, 1.2, 12, 2, 13, 3, 15, 4.5),
    ring: linearRamp(10, 0, 11.9, 0, 13, 1.4, 15, 2),
  },
};

export const stationSourceId = (tier: StationTier) => `stations-${tier}`;
export const stationLayerId = (tier: StationTier) => `stations-${tier}-mark`;
export const STATION_MARK_LAYERS = TIERS.map(stationLayerId);
export const stationNameLayerIds = (source: string): string[] =>
  source === stationSourceId(1) ? [`${source}-name`, `${source}-name-close`] : [`${source}-name`];

export function stationCollection(
  stations: readonly MapStation[],
): GeoJSON.FeatureCollection<GeoJSON.Point, StationProperties> {
  return {
    type: "FeatureCollection",
    features: stations.map(([id, name, lon, lat, z, trains]) => ({
      type: "Feature",
      properties: { id, name, z, trains },
      geometry: { type: "Point", coordinates: [lon, lat] },
    })),
  };
}

const isSelected = (selected: string): Json => ["==", ["get", "id"], selected];

function markLayer(
  tier: StationTier,
  style: MapStyleKind,
  selected: string | null,
): LayerSpecification {
  const theme = themeForStyle(style);
  const palette = mapPalette(style);
  const ink = colorValue("ink", theme);
  const rest = tier < 3 ? ink : palette.labelCity;
  const amber = colorValue("primary", theme);
  const stroke: Json = selected === null ? rest : ["case", isSelected(selected), amber, rest];
  return layer({
    id: stationLayerId(tier),
    type: "circle",
    source: stationSourceId(tier),
    minzoom: MARK_FROM_ZOOM[tier],
    filter: ["<=", ["get", "z"], ["zoom"]],
    layout: { "circle-sort-key": ["get", "trains"] },
    paint: {
      "circle-radius": MARKS[tier].radius,
      "circle-color":
        tier < 3 ? palette.land : ["step", ["zoom"], rest, tier === 3 ? 11 : 12, palette.land],
      "circle-stroke-color": stroke,
      "circle-stroke-width": MARKS[tier].ring,
      "circle-pitch-alignment": "viewport",
    },
  });
}

function labelLayer(
  id: string,
  tier: StationTier,
  style: MapStyleKind,
  selected: string | null,
  range: { minzoom: number; maxzoom?: number },
): LayerSpecification {
  const theme = themeForStyle(style);
  const palette = mapPalette(style);
  const main = tier === 1;
  const rest = main ? colorValue("ink", theme) : palette.labelCity;
  return symbolLayer(
    id,
    { source: stationSourceId(tier) },
    undefined,
    ["<=", ["get", "z"], ["zoom"]],
    {
      "text-field": ["get", "name"],
      "text-font": main ? FONT_BOLD : FONT_REGULAR,
      "text-size": main ? linearRamp(8, 11, 12, 14) : linearRamp(10, 10.5, 14, 13),
      "text-variable-anchor": ["left", "right", "top", "bottom"],
      "text-radial-offset": main ? 0.75 : 0.6,
      "text-justify": "auto",
      "text-max-width": 9,
      "text-padding": 3,
      "symbol-sort-key": ["-", 0, ["get", "trains"]],
    },
    {
      "text-color":
        selected === null
          ? rest
          : ["case", isSelected(selected), colorValue("primary-text", theme), rest],
      "text-halo-color": palette.halo,
      "text-halo-width": 1.6,
    },
    range,
  );
}

export interface StationOverlay {
  readonly sources: Record<string, SourceSpecification>;
  readonly marks: LayerSpecification[];
  readonly labels: LayerSpecification[];
  readonly topLabels: LayerSpecification[];
}

/** Marks under the trains, smaller tiers first, and names that give way to the names of places. */
export function stationOverlay(
  collections: StationCollections,
  style: MapStyleKind,
  selected: string | null,
): StationOverlay {
  const held = TIERS.filter((tier) => collections[tier] !== undefined);
  return {
    sources: Object.fromEntries(
      held.map((tier) => [
        stationSourceId(tier),
        {
          type: "geojson",
          data: collections[tier] as GeoJSON.FeatureCollection,
          promoteId: "id",
        } satisfies SourceSpecification,
      ]),
    ),
    marks: held.map((tier) => markLayer(tier, style, selected)),
    labels: held.map((tier) =>
      labelLayer(`stations-${tier}-name`, tier, style, selected, {
        minzoom: LABEL_FROM_ZOOM[tier],
        ...(tier === 1 ? { maxzoom: MAIN_FIRST_ZOOM } : {}),
      }),
    ),
    topLabels: held.includes(1)
      ? [
          labelLayer(MAIN_STATION_NAMES_LAYER_ID, 1, style, selected, {
            minzoom: MAIN_FIRST_ZOOM,
          }),
        ]
      : [],
  };
}
