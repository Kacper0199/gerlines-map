import type { ForecastPoint } from "@gerlines/schema/signals";
import table from "./mosmix-points.json" with { type: "json" };

/** One MOSMIX point: DWD id, name, latitude and longitude in decimal degrees, height in metres. */
export type MosmixPoint = readonly [
  id: string,
  name: string,
  lat: number,
  lon: number,
  heightM: number,
];

/** The limit of the temperature sites and the height band of the observation rule (pipelines/signals sources.py). */
export const POINT_LIMIT_M = 30_000;
export const HEIGHT_BAND_M = 300;
/** Around Germany's extent (47.27 to 55.06 N, 5.87 to 15.04 E) by more than the limit. */
export const POINT_BOUNDS = { south: 46.9, north: 55.4, west: 5.4, east: 15.5 } as const;

const EARTH_RADIUS_M = 6_371_008.8;

/** Great-circle distance in metres. */
export function distanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const p1 = lat1 * rad;
  const p2 = lat2 * rad;
  const dp = p2 - p1;
  const dl = (lon2 - lon1) * rad;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * DWD's catalogue writes degrees and minutes as `DD.MM` (50.52 is 50°52'); this gives decimal degrees, or null for a
 * value that is not one (the catalogue of 2026-11-18 has one, 41.60 for Gori in Georgia).
 */
export function degreesOf(text: string): number | null {
  if (!/^-?\d{1,3}\.\d{2}$/.test(text)) return null;
  const [degrees = "0", minutes = "0"] = text.replace("-", "").split(".");
  if (Number(minutes) >= 60) return null;
  const sign = text.startsWith("-") ? -1 : 1;
  return (sign * Math.round((Number(degrees) + Number(minutes) / 60) * 10_000)) / 10_000;
}

/**
 * The rows of `mosmix_stationskatalog.cfg` (dwd.de, fixed width, Latin-1): `ID ICAO NAME LAT LON ELEV`, with the header
 * repeated now and then. A row whose angles are not `DD.MM` is skipped and returned by id; any other shape throws.
 */
export function parseCatalogue(text: string): { points: MosmixPoint[]; skipped: string[] } {
  const points: MosmixPoint[] = [];
  const skipped: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "" || line.startsWith("ID ") || line.startsWith("-----")) continue;
    const id = line.slice(0, 5).trim();
    const name = line.slice(11, 31).trim();
    const [lat, lon, height, ...rest] = line.slice(32).trim().split(/\s+/);
    if (
      !/^[0-9A-Z]{3,5}$/.test(id) ||
      name === "" ||
      rest.length > 0 ||
      !/^-?\d+$/.test(height ?? "")
    ) {
      throw new Error(`catalogue row of an unknown form: ${line}`);
    }
    const latitude = degreesOf(lat ?? "");
    const longitude = degreesOf(lon ?? "");
    if (latitude === null || longitude === null) skipped.push(id);
    else points.push([id, name, latitude, longitude, Number(height)]);
  }
  return { points, skipped };
}

/** The point folders of the `single_stations/` listing: only these have a single-station file. */
export function parseListing(html: string): Set<string> {
  return new Set([...html.matchAll(/href="([0-9A-Z]{3,5})\/"/g)].map((match) => match[1] ?? ""));
}

export function withinBounds([, , lat, lon]: MosmixPoint): boolean {
  return (
    lat >= POINT_BOUNDS.south &&
    lat <= POINT_BOUNDS.north &&
    lon >= POINT_BOUNDS.west &&
    lon <= POINT_BOUNDS.east
  );
}

export const MOSMIX_POINTS: readonly MosmixPoint[] = table.points as unknown as MosmixPoint[];

/**
 * The forecast point of a place by the rule of the observation sites: the nearest point within the limit whose height
 * lies within the band of the place's height (`band`), else the nearest within the limit (`nearest_out_of_band`, or
 * `nearest` when the place has no height); null when no point lies within the limit. Ties go to the smaller id.
 */
export function forecastPoint(
  lat: number,
  lon: number,
  heightM: number | null,
  points: readonly MosmixPoint[] = MOSMIX_POINTS,
): ForecastPoint | null {
  let nearest: { point: MosmixPoint; distance: number } | null = null;
  let band: { point: MosmixPoint; distance: number } | null = null;
  const closer = (
    best: { point: MosmixPoint; distance: number } | null,
    point: MosmixPoint,
    distance: number,
  ) =>
    best === null ||
    distance < best.distance ||
    (distance === best.distance && point[0] < best.point[0]);
  for (const point of points) {
    const distance = distanceM(lat, lon, point[2], point[3]);
    if (distance > POINT_LIMIT_M) continue;
    if (closer(nearest, point, distance)) nearest = { point, distance };
    if (
      heightM !== null &&
      Math.abs(point[4] - heightM) <= HEIGHT_BAND_M &&
      closer(band, point, distance)
    ) {
      band = { point, distance };
    }
  }
  const chosen = band ?? nearest;
  if (chosen === null) return null;
  const [id, name, pointLat, pointLon, pointHeight] = chosen.point;
  return {
    id,
    name,
    role: band ? "band" : heightM === null ? "nearest" : "nearest_out_of_band",
    distanceM: Math.round(chosen.distance),
    heightDifferenceM: heightM === null ? null : Math.round((pointHeight - heightM) * 10) / 10,
    latitude: pointLat,
    longitude: pointLon,
  };
}
