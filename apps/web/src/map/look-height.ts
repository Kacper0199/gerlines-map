import { type ChasePose, Spring } from "./chase-rig.ts";
import { metresPerPixel } from "./terrain/elevation.ts";

/**
 * How fast the height the Follow camera looks at closes on the height wanted, as the angular frequency of a
 * critically damped spring (1/s): 95 % of a change in 1.9 s. On a climb of 2.5 % at 160 km/h, drawn 1.5 times as
 * steep, the camera then looks 1.3 m below the train, 7 px at zoom 18.2.
 */
export const LOOK_HEIGHT_RATE = 2.5;
/**
 * The relief may stand this share of the camera's height (over the point it looks at) above the train before the
 * camera looks at the relief instead: in a cutting and in a tunnel the camera clears (60 m of cover at zoom 18.2) it
 * stays on the train, which then keeps its place in the picture; under a higher ridge it rises just far enough to
 * stand 45 % of its height above it.
 */
export const COVER_SHARE = 0.55;
/** The point looked at is never deeper under the relief than this share of the camera's height, so the camera stays above it. */
export const FLOOR_SHARE = 0.7;

/**
 * Under a ridge (a train in a tunnel) Follow keeps looking at the train and stands back instead, until the relief stands
 * at most this share of the camera's height above the train: the camera then clears the ridge by more than half its
 * height, and the share under `COVER_SHARE` leaves room before the camera would have to look higher than the train.
 */
export const STAND_BACK_SHARE = 0.45;
/** Zoom levels Follow stands back by at most (sixteen times the camera's height); under a higher ridge it looks higher too. */
export const STAND_BACK_MAX_ZOOM = 4;

const RADIANS = Math.PI / 180;
const METRES_PER_DEGREE = 111_195;
/** MapLibre's camera stands 1.5 viewport heights from the point it looks at (a vertical field of view of 36.87 degrees). */
const CAMERA_DISTANCE_VIEWS = 1.5;
/** A camera this near the horizon has no height over its centre worth solving for. */
const MAX_PITCH_DEG = 85;
const REGROUND_ROUNDS = 4;

export type GroundAt = (lng: number, lat: number) => number | null | undefined;

function cameraDistance(pose: ChasePose, viewHeightPx: number): number {
  return CAMERA_DISTANCE_VIEWS * viewHeightPx * metresPerPixel(pose.zoom, pose.lat);
}

/** Metres the camera of a pose stands above the point it looks at, on a map `viewHeightPx` high. */
export function cameraAbove(pose: ChasePose, viewHeightPx: number): number {
  return cameraDistance(pose, viewHeightPx) * Math.cos(pose.pitch * RADIANS);
}

/** The point of the map the camera of a pose stands over: behind the centre, against the bearing. */
export function cameraFoot(pose: ChasePose, viewHeightPx: number): { lng: number; lat: number } {
  const back = cameraDistance(pose, viewHeightPx) * Math.sin(pose.pitch * RADIANS);
  const bearing = pose.bearing * RADIANS;
  return {
    lng: pose.lng - (back * Math.sin(bearing)) / (METRES_PER_DEGREE * Math.cos(pose.lat * RADIANS)),
    lat: pose.lat - (back * Math.cos(bearing)) / METRES_PER_DEGREE,
  };
}

/** The higher of the relief at two points; null when it is known at neither. */
export function higherGround(
  a: number | null | undefined,
  b: number | null | undefined,
): number | null {
  const known = [a, b].filter(
    (value): value is number => typeof value === "number" && Number.isFinite(value),
  );
  return known.length === 0 ? null : Math.max(...known);
}

/**
 * The height Follow wants to look at (metres as drawn): the train's own, which is smooth along the track, so the
 * train keeps its place on the screen on a bridge, an embankment and in a cutting. Where the relief stands far above
 * the train (a ridge over a tunnel) it is the relief less `COVER_SHARE` of the camera's height. The relief alone for a
 * train without a height, the train alone while the relief is not known, nothing when neither is.
 */
export function wantedHeight(
  train: number | undefined,
  ground: number | null | undefined,
  above: number,
): number | undefined {
  const known = typeof ground === "number" && Number.isFinite(ground);
  if (train === undefined || !Number.isFinite(train)) return known ? (ground as number) : undefined;
  return known ? Math.max(train, (ground as number) - COVER_SHARE * above) : train;
}

/**
 * The height the Follow camera looks at on the relief. MapLibre keeps the centre of a map on the terrain under it, read
 * anew in every frame, so a camera that runs along a track rose and fell with every step of the terrain model (13 m
 * in one frame on a high-speed line). Follow holds the height itself instead: it follows the height wanted on a
 * critically damped spring, so a change of any size starts and ends gently and never shows as a step.
 */
export class LookHeight {
  private readonly spring = new Spring(0);
  private live = false;

  get seeded(): boolean {
    return this.live;
  }

  get value(): number {
    return this.spring.value;
  }

  /** Takes the height the camera looks at as it stands, at rest. */
  seed(height: number): void {
    this.spring.set(height);
    this.live = true;
  }

  release(): void {
    this.live = false;
  }

  /**
   * The height of this frame, `dt` seconds after the last one; `cut` puts it on the height wanted at once. `ground`
   * is the relief under the camera's centre (null while unknown) and `above` the camera's height over that centre.
   */
  step(
    wanted: number,
    ground: number | null | undefined,
    above: number,
    dt: number,
    cut = false,
  ): number {
    if (cut) this.spring.set(wanted);
    else this.spring.step(wanted, LOOK_HEIGHT_RATE, Math.max(0, dt));
    if (typeof ground === "number" && Number.isFinite(ground)) {
      const floor = ground - FLOOR_SHARE * above;
      if (this.spring.value < floor) {
        this.spring.value = floor;
        this.spring.velocity = Math.max(0, this.spring.velocity);
      }
    }
    return this.spring.value;
  }
}

/**
 * The centre and zoom that look at the relief from where the camera of `pose` stands while it looks at a point
 * `height` metres up: the camera does not move, so giving the height back to the map shows as nothing. Null where the
 * relief is not known along the way, or the camera is at or under it.
 */
export function regrounded(
  pose: ChasePose,
  height: number,
  ground: GroundAt,
  viewHeightPx: number,
): { lng: number; lat: number; zoom: number } | null {
  if (!(pose.pitch < MAX_PITCH_DEG)) return null;
  const pitch = pose.pitch * RADIANS;
  const bearing = pose.bearing * RADIANS;
  const distance = cameraDistance(pose, viewHeightPx);
  const altitude = height + distance * Math.cos(pitch);
  const east = METRES_PER_DEGREE * Math.cos(pose.lat * RADIANS);
  const at = (reach: number) => {
    const along = (reach - distance) * Math.sin(pitch);
    return {
      lng: pose.lng + (along * Math.sin(bearing)) / east,
      lat: pose.lat + (along * Math.cos(bearing)) / METRES_PER_DEGREE,
    };
  };
  let reach = distance;
  for (let round = 0; round < REGROUND_ROUNDS; round += 1) {
    const point = at(reach);
    const under = ground(point.lng, point.lat);
    if (typeof under !== "number" || !Number.isFinite(under)) return null;
    reach = (altitude - under) / Math.cos(pitch);
    if (!(reach > 0)) return null;
  }
  return { ...at(reach), zoom: pose.zoom + Math.log2(distance / reach) };
}

/**
 * The zoom levels the camera of a pose that stands `above` metres over the train must step back by, so the relief
 * `cover` metres above the train is at most `STAND_BACK_SHARE` of its height: 0 where it is already, at most
 * `STAND_BACK_MAX_ZOOM`.
 */
export function standBackZoom(cover: number, above: number): number {
  if (!(cover > 0) || !(above > 0)) return 0;
  const needed = Math.log2(cover / (STAND_BACK_SHARE * above));
  return Number.isFinite(needed) ? Math.min(STAND_BACK_MAX_ZOOM, Math.max(0, needed)) : 0;
}

/**
 * How far Follow stands back from the train under a ridge, in zoom levels on a critically damped spring at
 * `LOOK_HEIGHT_RATE`: the camera backs away as a tunnel's cover grows and comes close again after the portal, gently,
 * while the train keeps its place in the picture.
 */
export class StandBack {
  private readonly spring = new Spring(0);

  get value(): number {
    return this.spring.value;
  }

  /** The stand back of this frame, `dt` seconds after the last one; `cut` puts it on `wanted` at once. */
  step(wanted: number, dt: number, cut = false): number {
    if (cut) this.spring.set(wanted);
    else this.spring.step(wanted, LOOK_HEIGHT_RATE, Math.max(0, dt));
    if (!(this.spring.value > 0)) this.spring.set(0);
    return this.spring.value;
  }

  reset(): void {
    this.spring.set(0);
  }
}
