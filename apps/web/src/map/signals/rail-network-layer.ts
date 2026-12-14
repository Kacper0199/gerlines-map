import type { LayerSpecification, SourceSpecification } from "maplibre-gl";
import { type Json, layer, THIN_LINE_JOIN, zoomRamp } from "../style/layer-kit.ts";
import type { MapStyleKind } from "../style/map-styles.ts";
import { BASE_RAILS_CLOSE_ZOOM } from "../style/overlay.ts";
import { RAIL_NETWORK_COLOUR } from "./layer-colours.ts";

export const RAIL_NETWORK_SOURCE = "rail-network";
export const RAIL_NETWORK_LAYER = "rail-network";
export const RAIL_NETWORK_URL = "/rail/rail-network.geojson";
/** Faded out here, where the exact rails of the base map carry the picture alone. */
const GONE_ZOOM = 12;

/** Line opacity by traffic class, quiet to busy: a hint of the branch lines, the main lines clear. */
const OPACITY: Readonly<Record<MapStyleKind, readonly [number, number, number, number]>> = {
  dark: [0.55, 0.7, 0.85, 1],
  light: [0.55, 0.7, 0.85, 1],
  terrain: [0.6, 0.75, 0.9, 1],
  satellite: [0.5, 0.6, 0.7, 0.8],
};

function byTraffic(values: readonly [number, number, number, number], scale = 1): Json {
  const [quiet, ...busier] = values.map((value) => Math.round(value * scale * 100) / 100);
  return [
    "step",
    ["get", "traffic"],
    quiet as number,
    ...busier.flatMap((value, at) => [at + 1, value]),
  ];
}

const width = (...values: [number, number, number, number]): number =>
  byTraffic(values) as unknown as number;

export function railNetworkSource(origin: string): SourceSpecification {
  return { type: "geojson", data: `${origin}${RAIL_NETWORK_URL}`, tolerance: 0.2, maxzoom: 11 };
}

/** The lines the trains run on, one per railway, wider and clearer where more trains run a day. */
export function railNetworkLayers(style: MapStyleKind): LayerSpecification[] {
  return [
    layer({
      id: RAIL_NETWORK_LAYER,
      type: "line",
      source: RAIL_NETWORK_SOURCE,
      maxzoom: GONE_ZOOM,
      layout: {
        "line-join": THIN_LINE_JOIN,
        "line-cap": "round",
        "line-sort-key": ["get", "traffic"],
      },
      paint: {
        "line-color": RAIL_NETWORK_COLOUR[style],
        "line-width": zoomRamp(
          1.3,
          4,
          width(0.5, 0.6, 0.8, 1),
          6,
          width(0.8, 0.95, 1.15, 1.5),
          8,
          width(0.9, 1.1, 1.5, 2),
          BASE_RAILS_CLOSE_ZOOM,
          width(1, 1.2, 1.7, 2.3),
        ),
        "line-opacity": zoomRamp(
          1,
          BASE_RAILS_CLOSE_ZOOM,
          byTraffic(OPACITY[style]) as unknown as number,
          GONE_ZOOM,
          0,
        ),
      },
    }),
  ];
}
