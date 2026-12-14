import type { LineDetail } from "@gerlines/schema/lines";
import { cameraForPoints } from "../map/pitched-fit.ts";
import type { LineDirectionId } from "./store.ts";
import type { LonLat } from "./track.ts";

const METRES_PER_DEGREE = 111_320;
const DEGREES = Math.PI / 180;

/** Near side-on: the walls stand almost upright while the ground still shows where the line runs. */
export const LINE_PITCH = 62;
/** However much the shell takes, the line keeps at least this much of the screen. */
const MIN_FREE_WIDTH = 120;
const MIN_FREE_HEIGHT = 80;
const NO_PADDING = { top: 0, right: 0, bottom: 0, left: 0 };
/** A line whose ends lie closer than this share of its extent is a ring or a loop: its ends say nothing of its axis. */
const RING_CHORD_SHARE = 0.35;
export const LINE_MIN_ZOOM = 5;
export const LINE_MAX_ZOOM = 13.5;

export interface Padding {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export interface LineCameraInput {
  readonly coordinates: readonly LonLat[];
  readonly viewport: { readonly width: number; readonly height: number };
  readonly padding: Padding;
  /** Screen height kept free above the line for the bands and the train flags. */
  readonly bandPx: number;
  /** Look from the other side. */
  readonly flipped?: boolean;
  readonly pitch?: number;
}

export interface LineCamera {
  readonly center: LonLat;
  readonly zoom: number;
  readonly bearing: number;
  /** The first end of the line is on the right: the map looks from its other side. */
  readonly mirrored: boolean;
  readonly pitch: number;
  /** The padding to hand to the map, with the room for the bands added on top. */
  readonly padding: Padding;
}

interface Local {
  readonly x: Float64Array;
  readonly y: Float64Array;
  readonly lon0: number;
  readonly lat0: number;
  readonly scale: number;
}

function localMetres(coordinates: readonly LonLat[]): Local {
  let lon0 = 0;
  let lat0 = 0;
  for (const [lon, lat] of coordinates) {
    lon0 += lon;
    lat0 += lat;
  }
  lon0 /= coordinates.length;
  lat0 /= coordinates.length;
  const scale = Math.cos(lat0 * DEGREES);
  const x = new Float64Array(coordinates.length);
  const y = new Float64Array(coordinates.length);
  coordinates.forEach(([lon, lat], i) => {
    x[i] = (lon - lon0) * scale * METRES_PER_DEGREE;
    y[i] = (lat - lat0) * METRES_PER_DEGREE;
  });
  return { x, y, lon0, lat0, scale };
}

function principalAzimuth({ x, y }: Local): number {
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < x.length; i++) {
    const px = x[i] as number;
    const py = y[i] as number;
    sxx += px * px;
    syy += py * py;
    sxy += px * py;
  }
  const fromEast = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return 90 - fromEast / DEGREES;
}

function extentAlong(local: Local, azimuth: number): { min: number; max: number } {
  const sin = Math.sin(azimuth * DEGREES);
  const cos = Math.cos(azimuth * DEGREES);
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < local.x.length; i++) {
    const along = (local.x[i] as number) * sin + (local.y[i] as number) * cos;
    if (along < min) min = along;
    if (along > max) max = along;
  }
  return { min, max };
}

function normalised(degrees: number): number {
  const wrapped = ((((degrees + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 ? 180 : wrapped + 0;
}

/**
 * The compass direction the line runs in, from its first end to its last. A ring or a loop takes the direction it
 * stretches furthest in, pointing east.
 */
export function lineAzimuth(coordinates: readonly LonLat[]): number {
  const local = localMetres(coordinates);
  const last = local.x.length - 1;
  const dx = (local.x[last] as number) - (local.x[0] as number);
  const dy = (local.y[last] as number) - (local.y[0] as number);
  const principal = principalAzimuth(local);
  const span = extentAlong(local, principal);
  if (Math.hypot(dx, dy) >= RING_CHORD_SHARE * (span.max - span.min)) {
    return normalised(Math.atan2(dx, dy) / DEGREES);
  }
  const eastward = Math.sin(principal * DEGREES) >= 0 ? principal : principal + 180;
  return normalised(eastward);
}

/**
 * The coordinates a line is framed and turned by: the track of the direction shown, else its stops, the way round of the
 * first direction so the camera keeps its side when the reader switches.
 */
export function lineFrame(
  detail: Pick<LineDetail, "directions"> | undefined,
  direction: LineDirectionId = 0,
): readonly LonLat[] | null {
  const first = detail?.directions[0];
  if (!first) return null;
  const shown = detail.directions.find((entry) => entry.direction === direction) ?? first;
  const places = placesOf(shown);
  return runsAgainstFirst(detail, shown.direction) ? [...places].reverse() : places;
}

/** The shown direction starts nearer the first direction's end than its start: it runs the other way. */
export function runsAgainstFirst(
  detail: Pick<LineDetail, "directions">,
  direction: LineDirectionId,
): boolean {
  const first = detail.directions[0];
  const shown = detail.directions.find((entry) => entry.direction === direction);
  if (!(first && shown) || shown === first) return false;
  const start = placesOf(shown)[0];
  const along = placesOf(first);
  const [head, tail] = [along[0], along.at(-1)];
  if (!(start && head && tail)) return false;
  return squared(start, tail) < squared(start, head);
}

function placesOf(direction: LineDetail["directions"][number]): readonly LonLat[] {
  if (direction.geometry.coordinates.length >= 2) return direction.geometry.coordinates;
  return direction.stops.map((stop) => [stop.lon, stop.lat] as const);
}

const squared = ([lon, lat]: LonLat, [toLon, toLat]: LonLat): number =>
  ((lon - toLon) * Math.cos(lat * DEGREES)) ** 2 + (lat - toLat) ** 2;

/** The box around the places of a line, west and south first: what a line without a measured track is framed by. */
export function frameBounds(
  coordinates: readonly LonLat[],
): [[number, number], [number, number]] | null {
  if (coordinates.length < 2) return null;
  let west = Number.POSITIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;
  let south = Number.POSITIVE_INFINITY;
  let north = Number.NEGATIVE_INFINITY;
  for (const [lon, lat] of coordinates) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  return [
    [west, south],
    [east, north],
  ];
}

/**
 * From which side the line is looked at. North stays in the upper half of the map, so a line that runs westward is
 * seen with its first end on the right; `flipped` looks from the other side. `mirrored` says where the first end is,
 * so the diagram beside the map runs the same way.
 */
export function lineSide(
  coordinates: readonly LonLat[],
  flipped = false,
): { bearing: number; mirrored: boolean } {
  const facing = normalised(lineAzimuth(coordinates) - 90);
  const mirrored = Math.abs(facing) > 90 !== flipped;
  return { bearing: normalised(facing + (mirrored ? 180 : 0)), mirrored };
}

/**
 * The camera that shows the whole line from its side, running across the screen, fitted into the free area under the
 * room for the bands as the tilted camera draws it (its near side larger than its far side). The camera looks at the
 * middle of the whole map, so the map keeps no padding of its own.
 */
export function lineCamera(input: LineCameraInput): LineCamera {
  const { coordinates, viewport, bandPx } = input;
  const pitch = input.pitch ?? LINE_PITCH;
  const { bearing, mirrored } = lineSide(coordinates, input.flipped);
  const padding = { ...input.padding, top: input.padding.top + bandPx };
  const room = {
    ...padding,
    bottom: Math.min(padding.bottom, Math.max(0, viewport.height - padding.top - MIN_FREE_HEIGHT)),
    right: Math.min(padding.right, Math.max(0, viewport.width - padding.left - MIN_FREE_WIDTH)),
  };
  const fitted = cameraForPoints(
    coordinates,
    { ...viewport, pitch, bearing, principal: NO_PADDING },
    { room, maxZoom: LINE_MAX_ZOOM, minZoom: LINE_MIN_ZOOM },
  );
  const local = localMetres(coordinates);
  return {
    center: fitted?.center ?? [local.lon0, local.lat0],
    zoom: fitted?.zoom ?? LINE_MIN_ZOOM,
    bearing,
    mirrored,
    pitch,
    padding,
  };
}
