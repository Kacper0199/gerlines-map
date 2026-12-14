import {
  AROUND_DEG_PER_S,
  AROUND_PITCH_PERIOD_S,
  AROUND_PITCH_SWING,
  AROUND_ZOOM_PERIOD_S,
  AROUND_ZOOM_SWING,
} from "./camera-constants.ts";
import { shortestTurn } from "./chase-rig.ts";
import { aroundSpeed } from "./follow-framing.ts";

/**
 * The circle of the Around view: a bearing that goes round the compass whatever the track does, faster while the
 * camera stands behind the train and slower in front of it, and a slow breathing of pitch and zoom. It runs on the
 * time that passes on screen, so a fast playback does not spin it, and it is exact for any frame time.
 */
export class AroundCircle {
  private at = 0;
  private clock = 0;
  private sense: 1 | -1 = 1;

  /** The bearing the camera should look along now, in degrees, not wrapped. */
  get bearing(): number {
    return this.at;
  }

  /** What the breathing adds to the pitch now, in degrees. */
  get pitchSwing(): number {
    return AROUND_PITCH_SWING * Math.sin((2 * Math.PI * this.clock) / AROUND_PITCH_PERIOD_S);
  }

  /** What the breathing adds to the zoom now. */
  get zoomSwing(): number {
    return AROUND_ZOOM_SWING * Math.sin((2 * Math.PI * this.clock) / AROUND_ZOOM_PERIOD_S);
  }

  /** Starts the circle where the camera looks, clockwise. */
  begin(bearing: number): void {
    this.at = bearing;
    this.clock = 0;
    this.sense = 1;
  }

  /** A turn by hand: the circle goes on in the hand's direction. */
  steer(degrees: number): void {
    if (degrees !== 0) this.sense = degrees > 0 ? 1 : -1;
  }

  /** A step by a key moves the circle itself. */
  turn(degrees: number): void {
    this.at += degrees;
    this.steer(degrees);
  }

  /**
   * `dt` seconds pass. `heading` is the way the train runs and `handTurn` what a hand added to the bearing: together
   * they say where the camera stands around the train. While `holding` (a hand is on the view) only the breathing
   * goes on.
   */
  step(dt: number, heading: number | undefined, handTurn: number, holding: boolean): void {
    const seconds = Math.max(0, dt);
    this.clock += seconds;
    if (holding) return;
    const speedAt = (bearing: number) =>
      heading === undefined
        ? AROUND_DEG_PER_S
        : aroundSpeed(shortestTurn(heading, bearing + handTurn));
    const half = this.at + (this.sense * speedAt(this.at) * seconds) / 2;
    this.at += this.sense * speedAt(half) * seconds;
  }
}
