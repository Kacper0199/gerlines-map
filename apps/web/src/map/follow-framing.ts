import { metresPerPixel } from "../signature/camera-plan.ts";
import {
  AROUND_DEG_PER_S,
  AROUND_FRAMED_MAX_M,
  AROUND_FRAMED_MIN_M,
  AROUND_FRONT_WEIGHT,
  AROUND_MAX_ZOOM,
  AROUND_MIN_ZOOM,
  AROUND_PIVOT_MAX_M,
  FOLLOW_ANCHOR_MAX_M,
  FOLLOW_MAX_ZOOM,
  FOLLOW_MAX_ZOOM_COARSE,
  FOLLOW_MAX_ZOOM_SATELLITE,
  FRAME_MARGIN_PX,
  FRAME_MARGIN_SHARE,
} from "./camera-constants.ts";
import type { MapStyleKind } from "./style/map-styles.ts";
import type { ViewPadding } from "./view-padding.ts";

const RADIANS = Math.PI / 180;
/** MapLibre's camera stands this many viewport heights from the point it looks at (a vertical field of view of 36.87 degrees). */
const CAMERA_DISTANCE_HEIGHTS = 1.5;

/** The view a followed train is framed in: the viewport, the padding that places the centre, and the camera over it. */
export interface FrameView {
  readonly width: number;
  readonly height: number;
  readonly padding: ViewPadding;
  readonly pitch: number;
  readonly zoom: number;
  readonly lat: number;
}

export interface ScreenPoint {
  readonly x: number;
  readonly y: number;
}

export interface ScreenRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** The viewport less the padding: the part of the map nothing of the shell covers. */
export function freeRect(view: Pick<FrameView, "width" | "height" | "padding">): ScreenRect {
  const { padding } = view;
  return {
    left: padding.left,
    top: padding.top,
    right: view.width - padding.right,
    bottom: view.height - padding.bottom,
  };
}

function inset(rect: ScreenRect, x: number, y: number): ScreenRect {
  return { left: rect.left + x, top: rect.top + y, right: rect.right - x, bottom: rect.bottom - y };
}

/** The frame the head of a followed train stays in: the free map area less a margin on each side. */
export function safeFrame(view: Pick<FrameView, "width" | "height" | "padding">): ScreenRect {
  const free = freeRect(view);
  return inset(
    free,
    Math.min(FRAME_MARGIN_PX, FRAME_MARGIN_SHARE * Math.max(0, free.right - free.left)),
    Math.min(FRAME_MARGIN_PX, FRAME_MARGIN_SHARE * Math.max(0, free.bottom - free.top)),
  );
}

/** Where the map centre lies on screen: the middle of the free map area. */
export function screenCentre(view: Pick<FrameView, "width" | "height" | "padding">): ScreenPoint {
  const free = freeRect(view);
  return { x: (free.left + free.right) / 2, y: (free.top + free.bottom) / 2 };
}

/**
 * Where a point near the map centre lies on screen: `right` and `ahead` are ground metres from the centre across and
 * along the direction the camera looks in, `up` metres above the ground at the centre. Exact on a flat map.
 */
export function projectGround(view: FrameView, right: number, ahead: number, up = 0): ScreenPoint {
  const centre = screenCentre(view);
  const scale = metresPerPixel(view.zoom, view.lat);
  const distance = CAMERA_DISTANCE_HEIGHTS * view.height;
  const sin = Math.sin(view.pitch * RADIANS);
  const cos = Math.cos(view.pitch * RADIANS);
  const depth = distance + (ahead * sin - up * cos) / scale;
  return {
    x: centre.x + (distance * right) / scale / depth,
    y: centre.y - (distance * (ahead * cos + up * sin)) / scale / depth,
  };
}

/**
 * The radius in metres of the largest circle on the ground around the map centre that lies inside the safe frame. A
 * point this far from the centre is in the frame whatever the bearing, which is what keeps the head of a train in
 * view while the camera turns around it.
 */
export function safeRadiusM(view: FrameView): number {
  const centre = screenCentre(view);
  const frame = safeFrame(view);
  const distance = CAMERA_DISTANCE_HEIGHTS * view.height;
  const sin = Math.sin(view.pitch * RADIANS);
  const cos = Math.cos(view.pitch * RADIANS);
  const below = frame.bottom - centre.y;
  const above = centre.y - frame.top;
  const beside = Math.min(centre.x - frame.left, frame.right - centre.x);
  if (!(below > 0 && above > 0 && beside > 0 && distance > 0)) return 0;
  const near = (below * distance) / (distance * cos + below * sin);
  const far =
    distance * cos > above * sin
      ? (above * distance) / (distance * cos - above * sin)
      : Number.POSITIVE_INFINITY;
  const wide = (beside * distance) / Math.hypot(distance, beside * sin);
  return Math.max(0, Math.min(near, far, wide)) * metresPerPixel(view.zoom, view.lat);
}

/**
 * How far behind the head Follow centres the map: half the train, so a short one is framed whole, at most
 * `FOLLOW_ANCHOR_MAX_M`, and never further than the safe radius, so the head stays in the frame.
 */
export function anchorBackM(lengthM: number, safeRadius: number): number {
  if (!(lengthM > 0)) return 0;
  return Math.max(0, Math.min(lengthM / 2, FOLLOW_ANCHOR_MAX_M, safeRadius));
}

/**
 * How far behind the head Around turns: a quarter of the train, at most the middle of a first car, and never
 * further than the safe radius. The nose then stays near the middle of the picture all the way round.
 */
export function pivotBackM(lengthM: number, safeRadius: number): number {
  if (!(lengthM > 0)) return 0;
  return Math.max(0, Math.min(lengthM / 4, AROUND_PIVOT_MAX_M, safeRadius));
}

/** The width of the free map area Around fills with the train. */
const AROUND_FILL = 0.8;
const EARTH_CIRCUMFERENCE_M = 40_075_016.686;
const TILE_PX = 512;

/**
 * The zoom at which the first 60 to 80 m of the train fill most of the free map width: where Around stands by
 * itself. A train without a length is framed as 60 m.
 */
export function fitZoom(
  lengthM: number,
  view: Pick<FrameView, "width" | "padding" | "lat">,
): number {
  const framed = Math.min(
    AROUND_FRAMED_MAX_M,
    Math.max(AROUND_FRAMED_MIN_M, lengthM > 0 ? lengthM : AROUND_FRAMED_MIN_M),
  );
  const usable = AROUND_FILL * Math.max(1, view.width - view.padding.left - view.padding.right);
  const ground = EARTH_CIRCUMFERENCE_M * Math.cos(view.lat * RADIANS);
  const zoom = Math.log2((ground * usable) / (TILE_PX * framed));
  return Math.min(AROUND_MAX_ZOOM, Math.max(AROUND_MIN_ZOOM, zoom));
}

/**
 * How fast Around turns, in degrees a second, with the camera `offBehind` degrees round from straight behind the
 * train (0 looks along its heading, 180 looks at its nose).
 */
export function aroundSpeed(offBehind: number): number {
  return AROUND_DEG_PER_S * (1 + AROUND_FRONT_WEIGHT * Math.cos(offBehind * RADIANS));
}

/** The closest zoom Follow goes to: what the base map and the train's own drawing still carry. */
export function followCeiling(context: {
  readonly style: MapStyleKind;
  readonly terrain3d: boolean;
  /** Whether the followed train is drawn as cars and not as its marker. */
  readonly cars: boolean;
}): number {
  if (context.terrain3d || !context.cars) return FOLLOW_MAX_ZOOM_COARSE;
  return context.style === "satellite" ? FOLLOW_MAX_ZOOM_SATELLITE : FOLLOW_MAX_ZOOM;
}

/** A map tilted further than this counts as tilted. */
const TILTED_DEG = 1;

/**
 * The closest zoom the map goes to with nobody holding it up: on a tilted map Follow's ceiling for the style, as if the
 * train were drawn as cars, and `flat` on a map that lies flat.
 */
export function restZoom(
  context: { readonly style: MapStyleKind; readonly terrain3d: boolean; readonly pitch: number },
  flat: number,
): number {
  if (!(context.pitch > TILTED_DEG)) return flat;
  return Math.max(flat, followCeiling({ ...context, cars: true }));
}
