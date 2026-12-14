import type { MapWarning, MapWarnings } from "@gerlines/schema/map-data";
import type { LayerSpecification, SourceSpecification } from "maplibre-gl";
import { FONT_REGULAR, type Json, layer, linearRamp, symbolLayer } from "../style/layer-kit.ts";
import { type MapStyleKind, themeForStyle } from "../style/map-styles.ts";
import { mapPalette } from "../style/palette.ts";
import { WARNING_COLOURS } from "./layer-colours.ts";

const LEVEL_SOURCE = "warning-levels";
const AREA_SOURCE = "warning-areas";
const NAME_SOURCE = "warning-names";
export const WARNING_AREA_LAYER = "warning-areas";
const NAMES_FROM_ZOOM = 6;
const FILL_OPACITY: Readonly<Record<MapStyleKind, number>> = {
  dark: 0.16,
  light: 0.16,
  terrain: 0.18,
  satellite: 0.14,
};

type Position = readonly [number, number];

/** Twice the signed area of a ring and its centroid. */
function ringCentre(ring: readonly Position[]): { area: number; centre: [number, number] } {
  const [ox, oy] = ring[0] as Position;
  let area = 0;
  let x = 0;
  let y = 0;
  ring.forEach((point, i) => {
    const next = ring[(i + 1) % ring.length] as Position;
    const cross = (point[0] - ox) * (next[1] - oy) - (next[0] - ox) * (point[1] - oy);
    area += cross;
    x += cross * (point[0] + next[0] - 2 * ox);
    y += cross * (point[1] + next[1] - 2 * oy);
  });
  return area === 0
    ? { area, centre: [ox, oy] }
    : { area, centre: [ox + x / (3 * area), oy + y / (3 * area)] };
}

/** Where the name of a warning stands: the middle of its largest area. */
export function namePoint(warning: Pick<MapWarning, "area">): [number, number] | null {
  const centres = (warning.area?.coordinates ?? []).map((polygon) =>
    ringCentre(polygon[0] as Position[]),
  );
  centres.sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
  return centres[0]?.centre ?? null;
}

/** The text in the language of the interface, else in English, else the first one held; never translated by us. */
export function warningText(warning: Pick<MapWarning, "texts">, locale: string) {
  const find = (language: string) =>
    warning.texts.find((text) => text.language.toLowerCase().startsWith(language));
  return find(locale) ?? find("en") ?? warning.texts[0];
}

export interface WarningFeatures {
  readonly levels: GeoJSON.FeatureCollection;
  readonly areas: GeoJSON.FeatureCollection;
  readonly names: GeoJSON.FeatureCollection;
}

export function warningFeatures(answer: MapWarnings, locale: string): WarningFeatures {
  const collection = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({
    type: "FeatureCollection",
    features,
  });
  return {
    levels: collection(
      answer.levels.map(({ level, area }) => ({
        type: "Feature",
        properties: { level },
        geometry: area,
      })),
    ),
    areas: collection(
      answer.warnings.flatMap(({ id, level, area }) =>
        area ? [{ type: "Feature" as const, properties: { id, level }, geometry: area }] : [],
      ),
    ),
    names: collection(
      answer.warnings.flatMap((warning) => {
        const point = namePoint(warning);
        const event = warningText(warning, locale)?.event;
        if (!(point && event)) return [];
        return [
          {
            type: "Feature" as const,
            properties: { event, level: warning.level },
            geometry: { type: "Point" as const, coordinates: point },
          },
        ];
      }),
    ),
  };
}

function colourOf(style: MapStyleKind): Json {
  const [minor, moderate, severe, extreme] = WARNING_COLOURS[themeForStyle(style)];
  return ["match", ["get", "level"], 2, moderate, 3, severe, 4, extreme, minor];
}

export interface WarningOverlay {
  readonly sources: Record<string, SourceSpecification>;
  readonly areas: LayerSpecification[];
  readonly labels: LayerSpecification[];
}

/** A thin fill and a dashed outline per level below the rails, and the issuer's word for each event. */
export function warningOverlay(features: WarningFeatures, style: MapStyleKind): WarningOverlay {
  const colour = colourOf(style);
  const source = (data: GeoJSON.FeatureCollection): SourceSpecification => ({
    type: "geojson",
    data,
    tolerance: 0.2,
    maxzoom: 10,
  });
  return {
    sources: {
      [LEVEL_SOURCE]: source(features.levels),
      [AREA_SOURCE]: source(features.areas),
      [NAME_SOURCE]: { type: "geojson", data: features.names },
    },
    areas: [
      layer({
        id: "warning-fill",
        type: "fill",
        source: LEVEL_SOURCE,
        layout: { "fill-sort-key": ["get", "level"] },
        paint: {
          "fill-color": colour,
          "fill-opacity": FILL_OPACITY[style],
          "fill-antialias": false,
        },
      }),
      layer({
        id: "warning-outline",
        type: "line",
        source: LEVEL_SOURCE,
        layout: { "line-join": "round", "line-sort-key": ["get", "level"] },
        paint: {
          "line-color": colour,
          "line-width": linearRamp(5, 1, 9, 1.6),
          "line-dasharray": [4, 2.5],
          "line-opacity": 0.95,
        },
      }),
      layer({
        id: WARNING_AREA_LAYER,
        type: "fill",
        source: AREA_SOURCE,
        paint: { "fill-color": colour, "fill-opacity": 0 },
      }),
    ],
    labels: [
      symbolLayer(
        "warning-names",
        { source: NAME_SOURCE },
        undefined,
        undefined,
        {
          "text-field": ["get", "event"],
          "text-font": FONT_REGULAR,
          "text-size": linearRamp(6, 10, 9, 12),
          "text-max-width": 11,
          "text-padding": 12,
          "symbol-sort-key": ["-", 0, ["get", "level"]],
        },
        {
          "text-color": colour,
          "text-halo-color": mapPalette(style).halo,
          "text-halo-width": 1.6,
        },
        { minzoom: NAMES_FROM_ZOOM },
      ),
    ],
  };
}
