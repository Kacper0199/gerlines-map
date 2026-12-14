import type { ReachStation } from "@gerlines/schema/reach";
import type { ThemeName } from "../theme/tokens.ts";

export const REACH_HOURS = 6;

/**
 * One teal ramp, an hour a step, nearest with the most contrast to the land: checked as an ordinal ramp against the land
 * of both themes (monotone lightness, steps apart, the far end at least 2 to 1).
 */
export const REACH_COLOURS: Readonly<Record<ThemeName, readonly string[]>> = {
  dark: ["#DDF7F3", "#A8E0DA", "#74C4BD", "#4AA39D", "#2F827E", "#216B67"],
  light: ["#04282A", "#0A4548", "#12656A", "#26868B", "#47A0A4", "#6DB6B9"],
};

/** The hour a travel time falls in: 0 for up to 60 minutes, 5 for the sixth hour. */
export function hourOf(minutes: number): number {
  return Math.min(REACH_HOURS - 1, Math.max(0, Math.ceil(minutes / 60) - 1));
}

/** The stations within a time; the answer is sorted by it. */
export function within(stations: readonly ReachStation[], minutes: number): ReachStation[] {
  return stations.filter((station) => station[4] <= minutes);
}

/** How many of the stations fall in each hour. */
export function perHour(stations: readonly ReachStation[]): number[] {
  const counts = Array.from({ length: REACH_HOURS }, () => 0);
  for (const station of stations) {
    const hour = hourOf(station[4]);
    counts[hour] = (counts[hour] ?? 0) + 1;
  }
  return counts;
}

type Place = { readonly lon: number; readonly lat: number };
const EARTH_KM = 6371;
const radians = (degrees: number) => (degrees * Math.PI) / 180;

export function kmBetween(a: Place, b: Place): number {
  const lat = Math.sin(radians(b.lat - a.lat) / 2) ** 2;
  const lon = Math.sin(radians(b.lon - a.lon) / 2) ** 2;
  return (
    2 *
    EARTH_KM *
    Math.asin(Math.sqrt(lat + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * lon))
  );
}

export interface FarStation {
  readonly station: ReachStation;
  readonly km: number;
}

/** The stations farthest from the origin, farthest first. */
export function farthest(
  origin: Place,
  stations: readonly ReachStation[],
  count: number,
): FarStation[] {
  return stations
    .map((station) => ({
      station,
      km: kmBetween(origin, { lon: station[2], lat: station[3] }),
    }))
    .sort((a, b) => b.km - a.km)
    .slice(0, count);
}

export function reachBox(
  origin: Place,
  stations: readonly ReachStation[],
): [number, number, number, number] {
  const box: [number, number, number, number] = [origin.lon, origin.lat, origin.lon, origin.lat];
  for (const [, , lon, lat] of stations) {
    box[0] = Math.min(box[0], lon);
    box[1] = Math.min(box[1], lat);
    box[2] = Math.max(box[2], lon);
    box[3] = Math.max(box[3], lat);
  }
  return box;
}
