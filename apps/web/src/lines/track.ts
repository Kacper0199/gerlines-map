import { groundMetres } from "../profile/geometry.ts";

export type LonLat = readonly [number, number];

/** A measured track with the ground metres from its start at every vertex. */
export interface Track {
  readonly coordinates: readonly LonLat[];
  readonly along: Float64Array;
  readonly lengthM: number;
}

export function trackOf(coordinates: readonly LonLat[]): Track | null {
  if (coordinates.length < 2) return null;
  const along = new Float64Array(coordinates.length);
  for (let i = 1; i < coordinates.length; i++) {
    const [lon0, lat0] = coordinates[i - 1] as LonLat;
    const [lon1, lat1] = coordinates[i] as LonLat;
    along[i] = (along[i - 1] as number) + groundMetres(lon0, lat0, lon1, lat1);
  }
  const lengthM = along[along.length - 1] as number;
  return lengthM > 0 ? { coordinates, along, lengthM } : null;
}

function segmentAt(track: Track, metres: number): number {
  let low = 0;
  let high = track.along.length - 1;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if ((track.along[middle] as number) <= metres) low = middle;
    else high = middle;
  }
  return low;
}

/** The point `metres` along the track, on its own vertices and the straight pieces between neighbours; clamped to the ends. */
export function pointAt(track: Track, metres: number): LonLat {
  const clamped = Math.max(0, Math.min(track.lengthM, metres));
  const at = segmentAt(track, clamped);
  const [lon0, lat0] = track.coordinates[at] as LonLat;
  const [lon1, lat1] = track.coordinates[at + 1] as LonLat;
  const start = track.along[at] as number;
  const span = (track.along[at + 1] as number) - start;
  const fraction = span > 0 ? (clamped - start) / span : 0;
  return [lon0 + (lon1 - lon0) * fraction, lat0 + (lat1 - lat0) * fraction];
}

/** The track between two distances: both cut points and every vertex between them, in running order. */
export function sliceOf(track: Track, fromM: number, toM: number): LonLat[] {
  const from = Math.max(0, Math.min(track.lengthM, Math.min(fromM, toM)));
  const to = Math.max(0, Math.min(track.lengthM, Math.max(fromM, toM)));
  const out: LonLat[] = [pointAt(track, from)];
  for (let i = segmentAt(track, from) + 1; i < track.along.length; i++) {
    const metres = track.along[i] as number;
    if (metres >= to) break;
    if (metres > from) out.push(track.coordinates[i] as LonLat);
  }
  out.push(pointAt(track, to));
  return out;
}

/**
 * Distances a feed measured on the full track, brought onto this simplified one: the same share of the length, so a
 * stop at the end of the one is at the end of the other.
 */
export function scaledTo(track: Track, metres: number, measuredLengthM: number | null): number {
  if (measuredLengthM === null || measuredLengthM <= 0) return metres;
  return (metres / measuredLengthM) * track.lengthM;
}
