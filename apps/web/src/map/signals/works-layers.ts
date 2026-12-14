import type { MapWorks } from "@gerlines/schema/map-data";
import type { LayerSpecification, SourceSpecification } from "maplibre-gl";
import { type Json, layer, linearRamp, THIN_LINE_JOIN } from "../style/layer-kit.ts";
import { type MapStyleKind, themeForStyle } from "../style/map-styles.ts";
import { mapPalette } from "../style/palette.ts";
import { WORKS_COLOURS } from "./layer-colours.ts";

const WORKS_SOURCE = "works";
const LINE_LAYERS = ["works-lines", "disruption-lines"] as const;
export const WORKS_MARK_LAYERS = [...LINE_LAYERS, "works-points"] as const;

/** One feature per notice; the widest restriction and the disruptions lie on top. */
export function worksFeatures(answer: MapWorks): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: answer.notices.map(({ id, kind, severe, geometry }) => ({
      type: "Feature",
      properties: { id, kind, severe, rank: (kind === "disruption" ? 2 : 0) + (severe ? 1 : 0) },
      geometry: geometry as GeoJSON.Geometry,
    })),
  };
}

export interface WorksOverlay {
  readonly sources: Record<string, SourceSpecification>;
  readonly marks: LayerSpecification[];
}

const bySeverity = (severe: number, slight: number): Json => [
  "case",
  ["get", "severe"],
  severe,
  slight,
];

/** Works as a solid line, disruptions as a dashed one, a point where no matched line joins the ends; null draws nothing. */
export function worksOverlay(
  features: GeoJSON.FeatureCollection | null,
  style: MapStyleKind,
): WorksOverlay {
  if (features === null) return { sources: {}, marks: [] };
  const colours = WORKS_COLOURS[themeForStyle(style)];
  const { halo } = mapPalette(style);
  const line = (id: (typeof LINE_LAYERS)[number], kind: keyof typeof colours, dash?: number[]) =>
    layer({
      id,
      type: "line",
      source: WORKS_SOURCE,
      filter: ["all", ["==", ["geometry-type"], "LineString"], ["==", ["get", "kind"], kind]],
      layout: { "line-join": THIN_LINE_JOIN, "line-cap": "butt", "line-sort-key": ["get", "rank"] },
      paint: {
        "line-color": colours[kind],
        "line-width": [
          "interpolate",
          ["linear"],
          ["zoom"],
          5,
          bySeverity(2, 1.2),
          10,
          bySeverity(5, 3),
        ],
        "line-opacity": 0.9,
        ...(dash ? { "line-dasharray": dash } : {}),
      },
    });
  return {
    sources: { [WORKS_SOURCE]: { type: "geojson", data: features, tolerance: 0.2 } },
    marks: [
      line("works-lines", "works"),
      line("disruption-lines", "disruption", [2, 1.2]),
      layer({
        id: "works-points",
        type: "circle",
        source: WORKS_SOURCE,
        filter: ["==", ["geometry-type"], "Point"],
        layout: { "circle-sort-key": ["get", "rank"] },
        paint: {
          "circle-color": [
            "match",
            ["get", "kind"],
            "disruption",
            colours.disruption,
            colours.works,
          ],
          "circle-radius": linearRamp(5, 1.6, 8, 3, 12, 6),
          "circle-stroke-color": halo,
          "circle-stroke-width": linearRamp(5, 0.5, 10, 1.5),
        },
      }),
    ],
  };
}
