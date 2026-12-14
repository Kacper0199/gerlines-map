import type { StationTier } from "@gerlines/schema/map-data";

export interface RankedStation {
  readonly lon: number;
  readonly lat: number;
  readonly german: boolean;
}

/** Zoom from which every station of a tier is drawn, on the whole zooms a map filter can tell apart. */
export const TIER_ZOOM: Readonly<Record<StationTier, number>> = { 1: 7, 2: 8, 3: 9, 4: 10 };

/** The national view: the busiest main stations, far enough apart that the marks stay a pattern, not a crowd. */
export const NATIONAL_ZOOM = 4;
export const NATIONAL_SPACING_KM = 48;
export const NATIONAL_MAX = 60;

const KM_PER_DEGREE = 111.2;

function distanceKm(a: RankedStation, b: RankedStation): number {
  const scale = Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  return Math.hypot((a.lon - b.lon) * scale, a.lat - b.lat) * KM_PER_DEGREE;
}

/**
 * The zoom each station appears from; `stations` come busiest first. Among the main stations in
 * Germany the first of every neighbourhood, at most `NATIONAL_MAX`, stand in the national view.
 */
export function stationZooms(tier: StationTier, stations: readonly RankedStation[]): number[] {
  const national: RankedStation[] = [];
  return stations.map((station) => {
    if (
      tier === 1 &&
      station.german &&
      national.length < NATIONAL_MAX &&
      national.every((held) => distanceKm(held, station) >= NATIONAL_SPACING_KM)
    ) {
      national.push(station);
      return NATIONAL_ZOOM;
    }
    return TIER_ZOOM[tier];
  });
}
