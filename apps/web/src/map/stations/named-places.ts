import type { StationTier } from "@gerlines/schema/map-data";
import type { Json } from "../style/layer-kit.ts";
import { LABEL_FROM_ZOOM } from "./station-layers.ts";

/** A place this near a station of its name is the place the station is named after. */
export const NAMED_PLACE_RADIUS_M = 3000;
const EARTH_RADIUS_M = 6_371_000;
const SAINT = /^(St\.|Sankt) /;

export interface NamedPoint {
  readonly name: string;
  readonly lon: number;
  readonly lat: number;
}

export interface StationPoint extends NamedPoint {
  readonly tier: StationTier;
  /** The zoom from which the station is drawn. */
  readonly z: number;
}

/** A place a station label names already: the place's name, the station's spot and the zoom its name shows from. */
export interface NamedPlace extends NamedPoint {
  readonly zoom: number;
  /** The name of the station that names the place. */
  readonly station: string;
}

/** The names a place carries when a station is named after it: the same, with Sankt and St. read as one. */
export function placeNamesOf(station: string): string[] {
  const saint = SAINT.exec(station);
  if (!saint) return [station];
  const rest = station.slice(saint[0].length);
  return [station, `${saint[1] === "St." ? "Sankt" : "St."} ${rest}`];
}

function metresBetween(a: NamedPoint, b: NamedPoint): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * The places a station of the same name stands near. Tiles are filtered at whole zooms, so a place goes from the first
 * whole zoom at which the station's name is written.
 */
export function matchNamedPlaces(
  places: readonly NamedPoint[],
  stations: readonly StationPoint[],
): NamedPlace[] {
  const byName = new Map<string, StationPoint[]>();
  for (const station of stations) {
    for (const name of placeNamesOf(station.name)) {
      byName.set(name, [...(byName.get(name) ?? []), station]);
    }
  }
  const found: NamedPlace[] = [];
  for (const place of places) {
    for (const station of byName.get(place.name) ?? []) {
      if (metresBetween(place, station) >= NAMED_PLACE_RADIUS_M) continue;
      const zoom = Math.ceil(Math.max(LABEL_FROM_ZOOM[station.tier], station.z));
      found.push({
        name: place.name,
        lon: station.lon,
        lat: station.lat,
        zoom,
        station: station.name,
      });
    }
  }
  return found;
}

export const namedPlaceKey = (place: NamedPlace): string =>
  `${place.name}|${place.zoom}|${place.lon.toFixed(5)}|${place.lat.toFixed(5)}`;

function nearAny(spots: readonly NamedPlace[]): Json {
  const coordinates = spots.map((spot) => [spot.lon, spot.lat]);
  const geometry =
    coordinates.length === 1
      ? { type: "Point", coordinates: coordinates[0] }
      : { type: "MultiPoint", coordinates };
  return ["<", ["distance", geometry], NAMED_PLACE_RADIUS_M];
}

/** A filter that picks the base map's place points that `named` lists; nothing for none. */
export function namedPlacesFilter(named: readonly NamedPlace[]): Json | null {
  if (named.length === 0) return null;
  const byZoom = new Map<number, Map<string, NamedPlace[]>>();
  for (const place of named) {
    const names = byZoom.get(place.zoom) ?? new Map<string, NamedPlace[]>();
    byZoom.set(place.zoom, names);
    names.set(place.name, [...(names.get(place.name) ?? []), place]);
  }
  return [
    "any",
    ...[...byZoom.entries()]
      .sort(([a], [b]) => a - b)
      .map(
        ([zoom, names]): Json => [
          "all",
          [">=", ["zoom"], zoom],
          [
            "match",
            ["coalesce", ["get", "name"], ""],
            ...[...names.entries()].flatMap(([name, spots]) => [name, nearAny(spots)]),
            false,
          ],
        ],
      ),
  ];
}
