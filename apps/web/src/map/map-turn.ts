import { easeOutDesign } from "./easing.ts";
import type { OrbitSink } from "./follow-gestures.ts";

/** The glide after a turn carries the release speed on for this long, and goes at most this far. */
const GLIDE_S = 0.3;
const GLIDE_MAX_DEG = 45;
const GLIDE_MIN_DEG = 0.5;
const GLIDE_MS = 600;
/** A turn that comes to rest this close to north settles north up, as MapLibre's own rotation does. */
const NORTH_SNAP_DEG = 7;
const NORTH_MS = 200;

export interface TurnedMap {
  getBearing(): number;
  getPitch(): number;
  getMaxPitch(): number;
  jumpTo(camera: { bearing?: number; pitch?: number }): unknown;
  easeTo(camera: { bearing: number; duration: number; easing?: (t: number) => number }): unknown;
  stop(): unknown;
}

export interface MapTurnDeps {
  readonly map: TurnedMap;
  readonly reducedMotion: () => boolean;
  /** A turn by hand ended: the view is the reader's now. */
  readonly ended?: () => void;
}

function signed(degrees: number): number {
  const wrapped = ((((degrees + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 ? 180 : wrapped;
}

/**
 * Turns and tilts the map itself, where no train is followed: what a drag with Command or Ctrl steers on a free map.
 * Sideways it turns the map around its centre, upwards it tilts it, within the pitch the map allows at the time.
 */
export class MapTurn implements OrbitSink {
  private readonly deps: MapTurnDeps;

  constructor(deps: MapTurnDeps) {
    this.deps = deps;
  }

  begin(): boolean {
    this.deps.map.stop();
    return true;
  }

  turnBy(degrees: number): boolean {
    const { map } = this.deps;
    map.jumpTo({ bearing: map.getBearing() + degrees });
    return true;
  }

  tiltBy(degrees: number): boolean {
    const { map } = this.deps;
    const pitch = Math.max(0, Math.min(map.getMaxPitch(), map.getPitch() + degrees));
    if (pitch !== map.getPitch()) map.jumpTo({ pitch });
    return true;
  }

  turnRelease(degreesPerSecond: number): boolean {
    const { map } = this.deps;
    const bearing = map.getBearing();
    const glide = this.deps.reducedMotion()
      ? 0
      : Math.max(-GLIDE_MAX_DEG, Math.min(GLIDE_MAX_DEG, degreesPerSecond * GLIDE_S));
    if (Math.abs(glide) >= GLIDE_MIN_DEG) {
      map.easeTo({ bearing: bearing + glide, duration: GLIDE_MS, easing: easeOutDesign });
    } else if (bearing !== 0 && Math.abs(signed(bearing)) < NORTH_SNAP_DEG) {
      if (this.deps.reducedMotion()) map.jumpTo({ bearing: 0 });
      else map.easeTo({ bearing: 0, duration: NORTH_MS, easing: easeOutDesign });
    }
    this.deps.ended?.();
    return true;
  }
}
