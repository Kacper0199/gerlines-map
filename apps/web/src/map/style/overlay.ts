import type { LayerSpecification, SourceSpecification } from "maplibre-gl";
import { layer } from "./layer-kit.ts";
import type { MapStyleKind } from "./map-styles.ts";

/** From this zoom the rails of the base map, exact to the track, take over from the simplified rail network. */
export const BASE_RAILS_CLOSE_ZOOM = 10.5;

/** The base map's own rails: all of them, only close in (the rail network layer draws the rest), or none. */
export type BaseRails = "all" | "close" | "none";

export interface MapOverlay {
  readonly sources: Readonly<Record<string, SourceSpecification>>;
  /** Filled areas above the mask and below every rail. */
  readonly areas: readonly LayerSpecification[];
  /** Lines and marks between the rails and the trains. */
  readonly underTrains: readonly LayerSpecification[];
  /** Labels that give way to the names of places. */
  readonly labels: readonly LayerSpecification[];
  /** Labels placed before the names of places. */
  readonly topLabels: readonly LayerSpecification[];
  readonly baseRails: BaseRails;
  /** Motorways and their numbers start here, so at national zoom the rail lines are the only lines in the country. */
  readonly motorwaysFrom?: number;
}

export interface OverlayLook {
  readonly style: MapStyleKind;
}

export type OverlayOf = (look: OverlayLook) => MapOverlay;

const MOTORWAY_LAYERS = /^highway_(motorway_|name_motorway)/;

export function quietMotorways(
  layers: readonly LayerSpecification[],
  from: number | undefined,
): LayerSpecification[] {
  if (from === undefined) return [...layers];
  return layers.map((entry) =>
    MOTORWAY_LAYERS.test(entry.id)
      ? layer({ ...entry, minzoom: Math.max(entry.minzoom ?? 0, from) })
      : entry,
  );
}

export function baseRailsFor(
  layers: readonly LayerSpecification[],
  rails: BaseRails = "all",
): LayerSpecification[] {
  if (rails === "none") return [];
  if (rails === "all") return [...layers];
  return layers
    .filter((entry) => (entry.maxzoom ?? 24) > BASE_RAILS_CLOSE_ZOOM)
    .map((entry) =>
      layer({ ...entry, minzoom: Math.max(entry.minzoom ?? 0, BASE_RAILS_CLOSE_ZOOM) }),
    );
}
