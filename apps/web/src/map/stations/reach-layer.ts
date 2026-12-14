import type { ReachResponse } from "@gerlines/schema/reach";
import type { FilterSpecification, LayerSpecification, SourceSpecification } from "maplibre-gl";
import { REACH_COLOURS } from "../../reach/reach-model.ts";
import { type Json, layer, linearRamp } from "../style/layer-kit.ts";
import { type MapStyleKind, themeForStyle } from "../style/map-styles.ts";
import { mapPalette } from "../style/palette.ts";

export const REACH_SOURCE = "reach";
export const REACH_MARK_LAYER = "reach-mark";

export interface ReachProperties {
  readonly id: string;
  readonly name: string;
  readonly minutes: number;
  readonly changes: number;
}

export function reachFeatures(
  answer: ReachResponse,
): GeoJSON.FeatureCollection<GeoJSON.Point, ReachProperties> {
  return {
    type: "FeatureCollection",
    features: answer.stations.map(([id, name, lon, lat, minutes, changes]) => ({
      type: "Feature",
      properties: { id, name, minutes, changes },
      geometry: { type: "Point", coordinates: [lon, lat] },
    })),
  };
}

export function reachFilter(minutes: number): FilterSpecification {
  return ["<=", ["get", "minutes"], minutes];
}

const hovered: Json = ["boolean", ["feature-state", "hover"], false];
const grown = (radius: number) => ["case", hovered, radius + 2.5, radius] as unknown as number;

/** One dot a station and nothing between them: the timetable says nothing about the land around the stations. */
export function reachOverlay(
  features: GeoJSON.FeatureCollection,
  minutes: number,
  style: MapStyleKind,
): { sources: Record<string, SourceSpecification>; marks: LayerSpecification[] } {
  const [first = "", ...rest] = REACH_COLOURS[themeForStyle(style)];
  const colour = [
    "step",
    ["get", "minutes"],
    first,
    ...rest.flatMap((step, at) => [(at + 1) * 60 + 1, step]),
  ] as Json;
  return {
    sources: { [REACH_SOURCE]: { type: "geojson", data: features, promoteId: "id" } },
    marks: [
      layer({
        id: REACH_MARK_LAYER,
        type: "circle",
        source: REACH_SOURCE,
        filter: reachFilter(minutes),
        layout: { "circle-sort-key": ["-", 0, ["get", "minutes"]] },
        paint: {
          "circle-color": colour,
          "circle-radius": linearRamp(4, grown(2), 6, grown(3), 8, grown(4.5), 11, grown(7)),
          "circle-stroke-color": mapPalette(style).halo,
          "circle-stroke-width": linearRamp(5, 0.4, 9, 1.5),
          "circle-pitch-alignment": "viewport",
        },
      }),
    ],
  };
}
