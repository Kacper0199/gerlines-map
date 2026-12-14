import type { ViewPadding } from "./view-padding.ts";

export type FitPoint = readonly [number, number];
export type FitBounds = readonly [FitPoint, FitPoint];

/** MapLibre's vertical field of view when none is set. */
export const DEFAULT_FOV_DEG = 36.86989764584402;
const TILE_PX = 512;
const DEGREES = Math.PI / 180;
const SEARCH_STEPS = 60;
const ZOOM_STEPS = 40;
/** Pixels a fitted edge may stand past its room, for rounding. */
const SLACK_PX = 0.5;
/** A point this close to the camera's own plane is taken as behind it. */
const IN_FRONT = 1e-6;

/** The camera a fit ends in: what it looks at and how close. */
export interface FitCamera {
  readonly center: [number, number];
  readonly zoom: number;
}

/** The map a fit is computed for, as it stands at the end of the move. */
export interface FitView {
  readonly width: number;
  readonly height: number;
  readonly pitch: number;
  readonly bearing: number;
  /** The map's own padding at the end of the move: the camera looks at the middle of the room it leaves. */
  readonly principal: ViewPadding;
  readonly fovDeg?: number;
}

export interface FitRoom {
  /** The part of the screen the points must stay inside, as padding from the edges. */
  readonly room: ViewPadding;
  readonly maxZoom: number;
  readonly minZoom?: number;
}

interface Lens {
  readonly px: number;
  readonly py: number;
  readonly distance: number;
  readonly sin: number;
  readonly cos: number;
}

function mercator([lng, lat]: FitPoint): [number, number] {
  const y = Math.log(Math.tan(Math.PI / 4 + (lat * DEGREES) / 2));
  return [(lng + 180) / 360, (1 - y / Math.PI) / 2];
}

function lngLat(x: number, y: number): [number, number] {
  const lat = (360 / Math.PI) * Math.atan(Math.exp(Math.PI * (1 - 2 * y))) - 90;
  return [x * 360 - 180, lat];
}

function lens(view: FitView): Lens {
  const { width, height, principal } = view;
  const fov = (view.fovDeg ?? DEFAULT_FOV_DEG) * DEGREES;
  const pitch = view.pitch * DEGREES;
  return {
    px: principal.left + (width - principal.left - principal.right) / 2,
    py: principal.top + (height - principal.top - principal.bottom) / 2,
    distance: (0.5 / Math.tan(fov / 2)) * height,
    sin: Math.sin(pitch),
    cos: Math.cos(pitch),
  };
}

/** Turns a mercator point by the map's bearing, so screen up is minus y. */
function turned(bearing: number, [x, y]: readonly [number, number]): [number, number] {
  const angle = -bearing * DEGREES;
  return [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle)];
}

function cross(o: readonly number[], a: readonly number[], b: readonly number[]): number {
  return (
    ((a[0] as number) - (o[0] as number)) * ((b[1] as number) - (o[1] as number)) -
    ((a[1] as number) - (o[1] as number)) * ((b[0] as number) - (o[0] as number))
  );
}

/** The corners of the smallest convex shape around the points: a tilted view draws straight lines straight, so they bound the drawing. */
function hull(points: readonly [number, number][]): [number, number][] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (sorted.length <= 2) return sorted;
  const lower: [number, number][] = [];
  for (const point of sorted) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2] as number[], lower[lower.length - 1] as number[], point) <= 0
    ) {
      lower.pop();
    }
    lower.push(point);
  }
  const upper: [number, number][] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const point = sorted[i] as [number, number];
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2] as number[], upper[upper.length - 1] as number[], point) <= 0
    ) {
      upper.pop();
    }
    upper.push(point);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** The screen point of a turned mercator offset in pixels, or null behind the camera. */
function onScreen(l: Lens, dx: number, dy: number): { x: number; y: number } | null {
  const depth = l.distance - l.sin * dy;
  if (depth <= IN_FRONT * l.distance) return null;
  return { x: l.px + (l.distance * dx) / depth, y: l.py + (l.distance * l.cos * dy) / depth };
}

/** Where a place is drawn on a map at `camera`, as MapLibre draws a flat ground; null behind the camera. */
export function projectOnView(
  view: FitView,
  camera: { readonly center: FitPoint; readonly zoom: number },
  point: FitPoint,
): { x: number; y: number } | null {
  const scale = TILE_PX * 2 ** camera.zoom;
  const [x, y] = turned(view.bearing, mercator(point));
  const [cx, cy] = turned(view.bearing, mercator(camera.center));
  return onScreen(lens(view), (x - cx) * scale, (y - cy) * scale);
}

/** The corners of a box, west and south first. */
export function boxPoints([[west, south], [east, north]]: FitBounds): FitPoint[] {
  return [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
  ];
}

function bisect(low: number, high: number, wantsHigher: (value: number) => boolean): number {
  let lo = low;
  let hi = high;
  for (let i = 0; i < SEARCH_STEPS; i++) {
    const mid = (lo + hi) / 2;
    if (wantsHigher(mid)) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

interface Placed {
  readonly cx: number;
  readonly cy: number;
  readonly fits: boolean;
}

/**
 * Places turned points at one zoom, centred in the room: first along the screen's height (a ground row is drawn at
 * one height whatever its x), then across.
 */
function place(
  points: readonly [number, number][],
  l: Lens,
  scale: number,
  edges: { top: number; bottom: number; left: number; right: number },
): Placed {
  let north = Number.POSITIVE_INFINITY;
  let south = Number.NEGATIVE_INFINITY;
  let west = Number.POSITIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;
  for (const [x, y] of points) {
    north = Math.min(north, y);
    south = Math.max(south, y);
    west = Math.min(west, x);
    east = Math.max(east, x);
  }
  const rowY = (dy: number) => {
    const depth = l.distance - l.sin * dy;
    return depth <= IN_FRONT * l.distance
      ? Number.POSITIVE_INFINITY
      : l.py + (l.distance * l.cos * dy) / depth;
  };
  const nearest = l.sin > 0 ? south - ((l.distance / l.sin) * (1 - 1e-9)) / scale : north - 2;
  const top = (cy: number) => rowY((north - cy) * scale);
  const bottom = (cy: number) => rowY((south - cy) * scale);
  const cy = bisect(
    nearest,
    north + 2,
    (value) => top(value) - edges.top > edges.bottom - bottom(value),
  );
  const spread = (cx: number) => {
    let left = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    for (const [x, y] of points) {
      const p = onScreen(l, (x - cx) * scale, (y - cy) * scale);
      if (p === null) return { left: Number.NEGATIVE_INFINITY, right: Number.POSITIVE_INFINITY };
      left = Math.min(left, p.x);
      right = Math.max(right, p.x);
    }
    return { left, right };
  };
  const cx = bisect(west - 2, east + 2, (value) => {
    const { left, right } = spread(value);
    return left - edges.left > edges.right - right;
  });
  const { left, right } = spread(cx);
  const fits =
    top(cy) >= edges.top - SLACK_PX &&
    bottom(cy) <= edges.bottom + SLACK_PX &&
    left >= edges.left - SLACK_PX &&
    right <= edges.right + SLACK_PX;
  return { cx, cy, fits };
}

/**
 * The camera that frames the points inside the room at the view's tilt and bearing. MapLibre's own fit frames the
 * box as seen from straight above, so on a tilted map the near side runs past the room and the far side leaves it
 * half empty; here each point is drawn as the tilted camera draws it. The closest zoom that shows every point in
 * the room wins; undefined where the room has no size.
 */
export function cameraForPoints(
  places: readonly FitPoint[],
  view: FitView,
  fit: FitRoom,
): FitCamera | undefined {
  const { room } = fit;
  const edges = {
    top: room.top,
    bottom: view.height - room.bottom,
    left: room.left,
    right: view.width - room.right,
  };
  if (places.length === 0 || edges.bottom <= edges.top || edges.right <= edges.left) {
    return undefined;
  }
  const points = hull(places.map((point) => turned(view.bearing, mercator(point))));
  const l = lens(view);
  const minZoom = fit.minZoom ?? 0;
  const at = (zoom: number) => place(points, l, TILE_PX * 2 ** zoom, edges);
  let zoom = fit.maxZoom;
  if (!at(fit.maxZoom).fits) {
    let lo = minZoom;
    let hi = fit.maxZoom;
    for (let i = 0; i < ZOOM_STEPS; i++) {
      const mid = (lo + hi) / 2;
      if (at(mid).fits) lo = mid;
      else hi = mid;
    }
    zoom = lo;
  }
  const placed = at(zoom);
  const [x, y] = turned(-view.bearing, [placed.cx, placed.cy]);
  return { center: lngLat(x, y), zoom };
}
