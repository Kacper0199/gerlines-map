import type { Layer } from "@deck.gl/core";
import { PathLayer } from "@deck.gl/layers";
import type { Fleet } from "../cars/fleet.ts";
import { hexToRgb } from "../theme/tokens.ts";
import { routeJoin } from "./route-split.ts";
import { TRAIN_ANCHOR_LAYER_ID } from "./style/build-style.ts";

const METRES_PER_DEGREE = 111_195;
const RADIANS = Math.PI / 180;
/** From the last bogie to the end of the train, so the ground mark ends under the tail. */
const OVERHANG_M = 4;
/**
 * A plain roof for the cars of a followed train, so its roof band does not read as the route. A followed train has
 * nothing in the selection colour on it, under it or behind it: its mark lies on the track ahead of its nose, where
 * the route ahead starts (`train-layers.ts`).
 */
export const FOLLOWED_ROOF_RGB: readonly [number, number, number] = [74, 77, 82];

function groundMetres(lonA: number, latA: number, lonB: number, latB: number): number {
  const dx = (lonB - lonA) * Math.cos(((latA + latB) / 2) * RADIANS);
  return Math.hypot(dx, latB - latA) * METRES_PER_DEGREE;
}

/** Ground metres from the head of the selected train to its far end, behind its last bogie; 0 when it has no cars. */
export function selectedTrainLength(
  fleet: Pick<Fleet, "count" | "positions" | "selected"> | undefined,
  head: { readonly lon: number; readonly lat: number },
): number {
  if (!fleet) return 0;
  let farthest = -1;
  for (let i = 0; i < fleet.count; i += 1) {
    if ((fleet.selected[i] as number) < 0.5) continue;
    const lon = fleet.positions[3 * i] as number;
    const lat = fleet.positions[3 * i + 1] as number;
    farthest = Math.max(farthest, groundMetres(head.lon, head.lat, lon, lat));
  }
  return farthest < 0 ? 0 : farthest + OVERHANG_M;
}

/**
 * The last `metres` of an XYZ path that ends at the train's head: the track the train stands on, from under its
 * tail to its nose. The first point is interpolated on the segment where the length runs out.
 */
export function tailOfPath(passed: Float32Array, metres: number): Float32Array {
  const points = Math.floor(passed.length / 3);
  if (metres <= 0 || points < 2) return new Float32Array(0);
  let left = metres;
  for (let i = points - 1; i > 0; i -= 1) {
    const a = 3 * (i - 1);
    const b = 3 * i;
    const length = groundMetres(
      passed[a] as number,
      passed[a + 1] as number,
      passed[b] as number,
      passed[b + 1] as number,
    );
    if (length >= left && length > 0) {
      const share = left / length;
      const tail = new Float32Array(3 * (points - i) + 3);
      for (let k = 0; k < 3; k += 1) {
        tail[k] =
          (passed[b + k] as number) +
          ((passed[a + k] as number) - (passed[b + k] as number)) * share;
      }
      tail.set(passed.subarray(b), 3);
      return tail;
    }
    left -= length;
  }
  return passed.slice();
}

/**
 * The first `metres` of an XYZ path that starts at the train's head: the track ahead of it. The last point is
 * interpolated on the segment where the length runs out.
 */
export function headOfPath(ahead: Float32Array, metres: number): Float32Array {
  const points = Math.floor(ahead.length / 3);
  if (metres <= 0 || points < 2) return new Float32Array(0);
  let left = metres;
  for (let i = 0; i < points - 1; i += 1) {
    const a = 3 * i;
    const b = 3 * (i + 1);
    const length = groundMetres(
      ahead[a] as number,
      ahead[a + 1] as number,
      ahead[b] as number,
      ahead[b + 1] as number,
    );
    if (length >= left && length > 0) {
      const share = left / length;
      const head = new Float32Array(b + 3);
      head.set(ahead.subarray(0, b));
      for (let k = 0; k < 3; k += 1) {
        head[b + k] =
          (ahead[a + k] as number) + ((ahead[b + k] as number) - (ahead[a + k] as number)) * share;
      }
      return head;
    }
    left -= length;
  }
  return ahead.slice();
}

/**
 * The point on the track `metres` ahead of the train's head, walking an XYZ path that starts at the head (the route
 * ahead). Where the path is unknown or ends sooner, the walk goes straight on along the train's bearing.
 */
export function pointAhead(
  ahead: Float32Array | undefined,
  metres: number,
  head: { readonly lon: number; readonly lat: number; readonly bearing: number },
): { lon: number; lat: number } {
  let { lon, lat } = head;
  let left = Math.max(0, metres);
  const points = ahead ? Math.floor(ahead.length / 3) : 0;
  for (let i = 1; i < points && left > 0; i += 1) {
    const toLon = (ahead as Float32Array)[3 * i] as number;
    const toLat = (ahead as Float32Array)[3 * i + 1] as number;
    const length = groundMetres(lon, lat, toLon, toLat);
    if (length >= left && length > 0) {
      const share = left / length;
      return { lon: lon + (toLon - lon) * share, lat: lat + (toLat - lat) * share };
    }
    left -= length;
    lon = toLon;
    lat = toLat;
  }
  if (left <= 0) return { lon, lat };
  const turn = head.bearing * RADIANS;
  return {
    lon: lon + (Math.sin(turn) * left) / METRES_PER_DEGREE / Math.cos(lat * RADIANS),
    lat: lat + (Math.cos(turn) * left) / METRES_PER_DEGREE,
  };
}

/**
 * The point on the track `metres` behind the train's head, walking back over the route's vertices (pairs of
 * longitude and latitude; `vertex` is the fractional index the head stands at). The start of the route when the
 * route is shorter than that.
 */
export function pointBehind(
  path: Float32Array,
  vertex: number,
  lon: number,
  lat: number,
  metres: number,
): { lon: number; lat: number } {
  let fromLon = lon;
  let fromLat = lat;
  let left = Math.max(0, metres);
  for (let i = routeJoin(path, vertex, lon, lat).last; i >= 0 && left > 0; i -= 1) {
    const toLon = path[2 * i] as number;
    const toLat = path[2 * i + 1] as number;
    const length = groundMetres(fromLon, fromLat, toLon, toLat);
    if (length >= left && length > 0) {
      const share = left / length;
      return { lon: fromLon + (toLon - fromLon) * share, lat: fromLat + (toLat - fromLat) * share };
    }
    left -= length;
    fromLon = toLon;
    fromLat = toLat;
  }
  return { lon: fromLon, lat: fromLat };
}

function groundPath(
  id: string,
  path: Float32Array | readonly Float32Array[],
  color: [number, number, number, number],
  widthM: number,
  opacity: number,
  depthFree: boolean,
): Layer {
  return new PathLayer({
    id,
    data: (path instanceof Float32Array ? [path] : path).map((one) => ({ path: one })),
    positionFormat: "XYZ",
    getPath: (d: { path: Float32Array }) => d.path as never,
    getColor: color,
    getWidth: widthM,
    widthUnits: "meters",
    jointRounded: true,
    opacity,
    pickable: false,
    parameters: depthFree
      ? { depthCompare: "always", depthWriteEnabled: false }
      : { depthWriteEnabled: false },
    beforeId: TRAIN_ANCHOR_LAYER_ID,
  } as never);
}

/** The sleepers' width under a track, the gauge between the rails and the width a rail is drawn with, in metres. */
const TRACK_BED_M = 2.4;
const TRACK_GAUGE_M = 1.435;
const TRACK_RAIL_M = 0.2;

/**
 * The track a followed train runs on, drawn from its own matched shape under the model: a bed and two rails, in
 * metres on the ground. The base map's rails come from another survey and lie a few metres beside the shape in
 * places, so without it the train would run next to a track and, in open country, over bare ground. The two rails
 * are a line as wide as the gauge and the rails, with a line in the bed's colour over its middle.
 */
export function ownTrackLayers(
  paths: readonly Float32Array[],
  colours: { readonly rail: string; readonly bed: string },
  opacity: number,
  depthFree: boolean,
): Layer[] {
  const drawn = paths.filter((path) => path.length >= 6);
  if (drawn.length === 0) return [];
  const rail: [number, number, number, number] = [...hexToRgb(colours.rail), 255];
  const bed: [number, number, number, number] = [...hexToRgb(colours.bed), 255];
  return [
    groundPath("own-track-bed", drawn, bed, TRACK_BED_M, opacity, depthFree),
    groundPath("own-track-rails", drawn, rail, TRACK_GAUGE_M + TRACK_RAIL_M, opacity, depthFree),
    groundPath("own-track-gauge", drawn, bed, TRACK_GAUGE_M - TRACK_RAIL_M, opacity, depthFree),
  ];
}
