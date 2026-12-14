import type { StationTier } from "@gerlines/schema/map-data";
import type { Json } from "../style/layer-kit.ts";
import {
  matchNamedPlaces,
  type NamedPlace,
  type NamedPoint,
  namedPlaceKey,
  namedPlacesFilter,
  placeNamesOf,
  type StationPoint,
} from "./named-places.ts";
import { stationNameLayerIds, stationSourceId } from "./station-layers.ts";

const BASE_SOURCE = "openmaptiles";
const TIERS: readonly StationTier[] = [1, 2, 3, 4];
/** Tiles arrive in bursts; the places are compared once a burst has settled. */
const SETTLE_MS = 400;
/** After a restyle the labels are placed again; the result is read back this much later. */
const RECHECK_MS = 1000;

interface QueriedFeature {
  readonly properties: Record<string, unknown> | null;
  readonly geometry: { readonly type: string; readonly coordinates?: unknown };
}

export interface NamedPlaceMap {
  getSource(id: string): unknown;
  getLayer(id: string): unknown;
  getZoom(): number;
  getBounds(): { contains(point: [number, number]): boolean };
  querySourceFeatures(id: string, params?: { sourceLayer?: string }): QueriedFeature[];
  queryRenderedFeatures(options: { layers: string[] }): QueriedFeature[];
  isMoving(): boolean;
  on(type: "moveend" | "sourcedata" | "idle", listener: () => void): unknown;
}

function pointOf(feature: QueriedFeature): NamedPoint | null {
  const name = feature.properties?.name;
  if (typeof name !== "string" || feature.geometry.type !== "Point") return null;
  const [lon, lat] = feature.geometry.coordinates as [number, number];
  return { name, lon, lat };
}

function shownStations(map: NamedPlaceMap): StationPoint[] | null {
  const held = TIERS.filter((tier) => map.getSource(stationSourceId(tier)) !== undefined);
  if (held.length === 0) return null;
  return held.flatMap((tier) =>
    map.querySourceFeatures(stationSourceId(tier)).flatMap((feature) => {
      const point = pointOf(feature);
      const z = Number(feature.properties?.z ?? 0);
      return point ? [{ ...point, tier, z }] : [];
    }),
  );
}

function drawnStationNames(map: NamedPlaceMap): Set<string> {
  const layers = TIERS.flatMap((tier) => stationNameLayerIds(stationSourceId(tier))).filter(
    (id) => map.getLayer(id) !== undefined,
  );
  if (layers.length === 0) return new Set();
  return new Set(
    map.queryRenderedFeatures({ layers }).flatMap((feature) => {
      const name = feature.properties?.name;
      return typeof name === "string" ? [name] : [];
    }),
  );
}

/**
 * Leaves out a place in view only while its station's label is drawn, so a station label that loses a collision never
 * takes the town's name with it. A town whose station lost its label after the town was hidden keeps its own name
 * for the visit, so the two labels never take turns. Places out of view or below their station's zoom keep what was
 * decided for them.
 * Returns whether anything changed.
 */
function judge(
  map: NamedPlaceMap,
  found: Map<string, NamedPlace>,
  kept: Set<string>,
  matches: NamedPlace[],
): boolean {
  const zoom = Math.floor(map.getZoom());
  const bounds = map.getBounds();
  const drawn = drawnStationNames(map);
  let changed = false;
  for (const place of matches) {
    if (place.zoom > zoom || !bounds.contains([place.lon, place.lat])) continue;
    const key = namedPlaceKey(place);
    if (drawn.has(place.station)) {
      if (kept.has(key)) continue;
      changed ||= !found.has(key);
      found.set(key, place);
    } else if (found.delete(key)) {
      kept.add(key);
      changed = true;
    }
  }
  return changed;
}

/**
 * Watches the tiles the map holds for places a shown station names already, so each place shows one name. The base map is
 * restyled only when what is left out changes; once no station is shown, every place comes back. Returns how to stop
 * watching.
 */
export function watchNamedPlaces(
  map: NamedPlaceMap,
  publish: (filter: Json | null) => void,
  settleMs = SETTLE_MS,
): () => void {
  const found = new Map<string, NamedPlace>();
  const kept = new Set<string>();
  let recheck: ReturnType<typeof setTimeout> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const compare = () => {
    timer = undefined;
    if (stopped) return;
    if (map.isMoving()) {
      timer = setTimeout(compare, settleMs);
      return;
    }
    const stations = shownStations(map);
    if (stations === null) {
      if (found.size === 0) return;
      found.clear();
      publish(null);
      return;
    }
    const names = new Set(stations.flatMap((station) => placeNamesOf(station.name)));
    const places = map
      .querySourceFeatures(BASE_SOURCE, { sourceLayer: "place" })
      .flatMap((feature) => {
        const name = feature.properties?.name;
        if (typeof name !== "string" || !names.has(name)) return [];
        const point = pointOf(feature);
        return point ? [point] : [];
      });
    if (!judge(map, found, kept, matchNamedPlaces(places, stations))) return;
    publish(found.size === 0 ? null : namedPlacesFilter([...found.values()]));
    clearTimeout(recheck);
    recheck = setTimeout(schedule, RECHECK_MS);
  };
  const schedule = () => {
    if (!stopped && timer === undefined) timer = setTimeout(compare, settleMs);
  };
  map.on("sourcedata", schedule);
  map.on("moveend", schedule);
  map.on("idle", schedule);
  return () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(recheck);
  };
}
