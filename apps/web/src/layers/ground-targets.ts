import type { MapGeoJSONFeature, Map as MapLibreMap } from "maplibre-gl";
import { WARNING_AREA_LAYER } from "../map/signals/warning-layers.ts";
import { WORKS_MARK_LAYERS } from "../map/signals/works-layers.ts";
import {
  REACH_MARK_LAYER,
  REACH_SOURCE,
  type ReachProperties,
} from "../map/stations/reach-layer.ts";
import {
  STATION_MARK_LAYERS,
  type StationProperties,
  stationNameLayerIds,
} from "../map/stations/station-layers.ts";
import type { GroundTargets } from "../map/train-map.ts";

const REACH_PX = { mouse: 7, touch: 18 } as const;

type QueryMap = Pick<
  MapLibreMap,
  "getLayer" | "getSource" | "queryRenderedFeatures" | "project" | "setFeatureState"
>;

export interface HoveredStation {
  readonly name: string;
  readonly x: number;
  readonly y: number;
  /** Of a station of the reach layer: the minutes and changes to it. */
  readonly reach?: Pick<ReachProperties, "minutes" | "changes">;
}

export interface GroundActions {
  station(station: StationProperties): void;
  reached(station: ReachProperties): void;
  warnings(ids: readonly string[], point: { readonly x: number; readonly y: number }): void;
  works(ids: readonly string[], point: { readonly x: number; readonly y: number }): void;
  /** The click met nothing of the layers. */
  nothing(): void;
  /** The station under the pointer whose name the map does not show already. */
  hover(station: HoveredStation | null): void;
}

/** The station mark nearest to a point within reach of the pointer. */
function stationAt(map: QueryMap, x: number, y: number, reach: number) {
  const layers = [...STATION_MARK_LAYERS, REACH_MARK_LAYER].filter((id) => map.getLayer(id));
  if (layers.length === 0) return null;
  const found = map.queryRenderedFeatures(
    [
      [x - reach, y - reach],
      [x + reach, y + reach],
    ],
    { layers },
  );
  let best: { feature: MapGeoJSONFeature; distance: number; x: number; y: number } | null = null;
  for (const feature of found) {
    if (feature.geometry.type !== "Point") continue;
    const place = map.project(feature.geometry.coordinates as [number, number]);
    const distance = Math.hypot(place.x - x, place.y - y);
    if (best === null || distance < best.distance) {
      best = { feature, distance, x: place.x, y: place.y };
    }
  }
  return best;
}

/** The works and disruptions within reach of a point, each once. */
function worksAt(map: QueryMap, x: number, y: number, reach: number): string[] {
  const layers = WORKS_MARK_LAYERS.filter((id) => map.getLayer(id));
  if (layers.length === 0) return [];
  const found = map.queryRenderedFeatures(
    [
      [x - reach, y - reach],
      [x + reach, y + reach],
    ],
    { layers },
  );
  return [...new Set(found.map(({ properties }) => String(properties.id)))];
}

/** Answers clicks and the pointer for station marks, works and warning areas; a train always comes first. */
export function groundTargets(
  map: QueryMap,
  actions: GroundActions,
  coarse: () => boolean,
): GroundTargets {
  let held: { source: string; id: string } | null = null;
  let named = false;
  const nameShown = (source: string, id: string) => {
    const layers = stationNameLayerIds(source).filter((layer) => map.getLayer(layer));
    return (
      layers.length > 0 &&
      map.queryRenderedFeatures({ layers }).some((feature) => feature.properties.id === id)
    );
  };
  const mark = (next: typeof held) => {
    if (held?.id === next?.id) return;
    if (held && map.getSource(held.source)) map.setFeatureState(held, { hover: false });
    if (next) map.setFeatureState(next, { hover: true });
    named = next !== null && nameShown(next.source, next.id);
    held = next;
  };
  const reach = () => (coarse() ? REACH_PX.touch : REACH_PX.mouse);
  return {
    click(x, y) {
      const station = stationAt(map, x, y, reach());
      if (station?.feature.source === REACH_SOURCE) {
        actions.reached(station.feature.properties as ReachProperties);
        return true;
      }
      if (station) {
        actions.station(station.feature.properties as StationProperties);
        return true;
      }
      const works = worksAt(map, x, y, reach());
      if (works.length > 0) {
        actions.works(works, { x, y });
        return true;
      }
      const areas = map.getLayer(WARNING_AREA_LAYER)
        ? map.queryRenderedFeatures([x, y], { layers: [WARNING_AREA_LAYER] })
        : [];
      if (areas.length === 0) {
        actions.nothing();
        return false;
      }
      actions.warnings([...new Set(areas.map((area) => String(area.properties.id)))], { x, y });
      return true;
    },
    hover(point) {
      const station = point && !coarse() ? stationAt(map, point.x, point.y, reach()) : null;
      if (!station) {
        mark(null);
        actions.hover(null);
        return false;
      }
      const { id, name } = station.feature.properties as StationProperties;
      mark({ source: station.feature.source, id });
      if (station.feature.source === REACH_SOURCE) {
        const { minutes, changes } = station.feature.properties as ReachProperties;
        actions.hover({ name, x: station.x, y: station.y, reach: { minutes, changes } });
        return true;
      }
      actions.hover(named ? null : { name, x: station.x, y: station.y });
      return true;
    },
  };
}
