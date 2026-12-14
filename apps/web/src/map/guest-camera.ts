import type { CameraLimit, CameraOwnership, GuestOwner } from "./camera-owner.ts";
import { easeOutDesign } from "./easing.ts";
import type { ViewPadding } from "./view-padding.ts";

/** Where a view outside the train map wants the camera: the centre lands `offset` pixels from the middle of the map. */
export interface GuestCamera {
  readonly center: readonly [number, number];
  readonly zoom: number;
  readonly bearing: number;
  readonly pitch: number;
  readonly offset: readonly [number, number];
}

/** How a view outside the train map frames an area: inside `padding` of the whole map, whatever padding was left on it. */
export interface GuestFit {
  readonly padding: ViewPadding;
  readonly maxZoom: number;
  readonly durationMs: number;
}

export type GuestBounds = [[number, number], [number, number]];

export const GUEST_MAX_PITCH = 68;
const GUEST_FLIGHT_MS = 1400;
const GUEST_LEAVE_MS = 600;
/** The name a line holds the pitch limit under. */
export const LINE_HOLD = "line";
const NO_PADDING: ViewPadding = { top: 0, bottom: 0, left: 0, right: 0 };

/** The part of the MapLibre map a guest moves. */
export interface GuestMap {
  getBearing(): number;
  getPitch(): number;
  easeTo(options: Record<string, unknown>): unknown;
  fitBounds(bounds: GuestBounds, options: Record<string, unknown>): unknown;
}

export interface GuestFlightsDeps {
  readonly map: GuestMap;
  readonly owner: Pick<CameraOwnership, "take" | "leave">;
  readonly pitchLimit: Pick<CameraLimit, "hold" | "drop">;
  readonly terrain3d: () => boolean;
  /** The pitch the map rests at on the relief. */
  readonly terrainPitch: number;
  readonly flightMs: (ms: number) => number;
  /** Before a guest moves the camera: a gesture or an entrance under way ends. */
  readonly begin: () => void;
  /** After a guest's move has started: the selected train's camera lets go (Follow ends, its limits fall). */
  readonly handOver: () => void;
}

/**
 * The camera of the views outside the train map. A line turns and tilts the whole map and holds the pitch limit up
 * while it is open, also under a train card that covers it; a journey is fitted north up. Each flight states the
 * whole pose, padding included, so nothing the selected train's camera left on the map shifts it.
 */
export class GuestFlights {
  private readonly deps: GuestFlightsDeps;

  constructor(deps: GuestFlightsDeps) {
    this.deps = deps;
  }

  /**
   * The line seen from its side: the camera eases there. Null ends the line view: the map turns north up and lies
   * flat again, or goes back to the relief's own tilt, unless another owner has the camera by then.
   */
  fly(camera: GuestCamera | null): void {
    const { map, owner, pitchLimit } = this.deps;
    this.deps.begin();
    if (camera === null) {
      if (owner.leave("line")) this.rest();
      pitchLimit.drop(LINE_HOLD);
      return;
    }
    owner.take("line");
    pitchLimit.hold(LINE_HOLD, GUEST_MAX_PITCH);
    map.easeTo({
      center: [camera.center[0], camera.center[1]],
      zoom: camera.zoom,
      bearing: camera.bearing,
      pitch: Math.min(camera.pitch, GUEST_MAX_PITCH),
      offset: [camera.offset[0], camera.offset[1]],
      padding: NO_PADDING,
      duration: this.deps.flightMs(GUEST_FLIGHT_MS),
      easing: easeOutDesign,
    });
    this.deps.handOver();
  }

  /**
   * Frames an area north up, flat except on the relief: a journey, or a line that has no measured track to stand
   * walls on and so is not seen from its side.
   */
  fit(bounds: GuestBounds, fit: GuestFit, owner: GuestOwner = "journey"): void {
    this.deps.begin();
    this.deps.owner.take(owner);
    this.deps.map.fitBounds(bounds, {
      padding: fit.padding,
      absolutePadding: true,
      maxZoom: fit.maxZoom,
      bearing: 0,
      ...(this.deps.terrain3d() ? {} : { pitch: 0 }),
      duration: this.deps.flightMs(fit.durationMs),
    });
    this.deps.handOver();
  }

  /** The fitted area is no longer shown: the camera stays where it is and belongs to nobody. */
  leaveFit(): void {
    this.deps.owner.leave("journey");
  }

  private rest(): void {
    const { map } = this.deps;
    const terrain = this.deps.terrain3d();
    if (map.getBearing() === 0 && (terrain || map.getPitch() === 0)) return;
    map.easeTo({
      bearing: 0,
      pitch: terrain ? this.deps.terrainPitch : 0,
      duration: this.deps.flightMs(GUEST_LEAVE_MS),
    });
  }
}
