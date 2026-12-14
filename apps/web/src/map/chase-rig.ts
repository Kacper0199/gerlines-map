import type { ViewPadding } from "./view-padding.ts";

/** Where the camera stands or should stand: the map centre, the view and the padding that places the centre. */
export interface ChasePose {
  readonly lng: number;
  readonly lat: number;
  readonly zoom: number;
  readonly bearing: number;
  readonly pitch: number;
  readonly padding: ViewPadding;
}

/** What a hand added to the view the chase wants: a turn and a tilt in degrees, on top of its bearing and pitch. */
export interface HandOffset {
  readonly turn: number;
  readonly tilt: number;
}

/** The train's place and the view the chase wants of it. */
export interface ChaseTarget extends ChasePose {
  /** How fast the centre closes on the train where a frame wants another pace than the rig's own (1/s). */
  readonly centreRate?: number;
  readonly hand?: HandOffset;
}

/** How fast each part of the view closes on its target, as the angular frequency of a critically damped spring (1/s). */
const CENTRE_RATE = 5;
const ZOOM_RATE = 2.5;
const PITCH_RATE = 3;
const BEARING_RATE = 1.2;
const PADDING_RATE = 5;
/**
 * A turn or a tilt by hand rides on a spring of its own, this fast: the view goes with the pointer and keeps a little
 * weight (95 % of the way in 0.4 s), while the view's own bearing and pitch keep their slow pace under it.
 */
const HAND_RATE = 12;
/** Limits that hold when targets change again before the view has settled. */
const ZOOM_MAX_PER_S = 6;
const BEARING_MAX_DEG_PER_S = 90;
const HAND_TURN_MAX_DEG_PER_S = 240;
const PADDING_MAX_PX_PER_S = 600;
/**
 * A train that moves further in one frame than this, and than four times its pace before, has jumped (a reversal at
 * a terminus, a correction): the camera glides to it. A jump beyond the limit or after a late frame is a cut.
 */
const JUMP_MIN_M = 30;
const JUMP_PACE_FACTOR = 4;
const JUMP_MAX_M = 600;
const ON_TIME_S = 0.25;
const GLIDE_RATE = 1.8;
const GLIDE_DONE_M = 0.5;
const METRES_PER_DEGREE = 111_195;
const RADIANS = Math.PI / 180;
const NO_HAND: HandOffset = { turn: 0, tilt: 0 };

/** The signed turn in degrees from one bearing to another, the short way round: within [-180, 180). */
export function shortestTurn(from: number, to: number): number {
  return ((((to - from + 180) % 360) + 360) % 360) - 180;
}

function normalBearing(bearing: number): number {
  const turned = shortestTurn(0, bearing);
  return turned === -180 ? 180 : turned;
}

/**
 * A critically damped spring: it leaves its place gently, closes on the target without passing it and keeps its
 * speed when the target moves, so a change of target never shows as a step. The step is exact for any frame time.
 * A step of no time changes nothing: there the speed limit is zero, and the rounding of the exact step alone, a
 * few billionths off the place, would otherwise set the spring off at its full speed limit, enough to carry a
 * padding past zero.
 */
export class Spring {
  value: number;
  velocity = 0;

  constructor(value: number) {
    this.value = value;
  }

  set(value: number): void {
    this.value = value;
    this.velocity = 0;
  }

  step(target: number, rate: number, dt: number, maxSpeed = Number.POSITIVE_INFINITY): number {
    if (dt <= 0) return this.value;
    const before = this.value;
    const away = before - target;
    const pull = (this.velocity + rate * away) * dt;
    const decay = Math.exp(-rate * dt);
    this.value = target + (away + pull) * decay;
    this.velocity = (this.velocity - rate * pull) * decay;
    const limit = maxSpeed * dt;
    if (Math.abs(this.value - before) > limit) {
      const direction = Math.sign(this.value - before);
      this.value = before + direction * limit;
      this.velocity = direction * maxSpeed;
    }
    return this.value;
  }
}

/**
 * The camera of Follow. It holds the camera as an offset from the train that springs to nothing, so a settled camera
 * sits on the train with no lag however fast the train runs, and engaging from anywhere is one continuous move. Zoom,
 * pitch, bearing and padding each follow their target on a spring of their own; the bearing turns the short way. A
 * train that jumps, or a new point to centre, goes into the offset, so the camera glides there. What a hand adds to
 * the bearing and the pitch has its own, faster springs.
 */
export class ChaseRig {
  private readonly east = new Spring(0);
  private readonly north = new Spring(0);
  private readonly zoom = new Spring(0);
  private readonly pitch = new Spring(0);
  private readonly bearing = new Spring(0);
  private readonly handTurn = new Spring(0);
  private readonly handTilt = new Spring(0);
  private readonly top = new Spring(0);
  private readonly bottom = new Spring(0);
  private readonly left = new Spring(0);
  private readonly right = new Spring(0);
  private live = false;
  private last: { lng: number; lat: number } | undefined;
  private pace: number | undefined;
  private gliding = false;
  private handTurnAsked = 0;

  get seeded(): boolean {
    return this.live;
  }

  /** How far the turn a hand asked for runs ahead of the camera, in degrees, signed, as of the last step. */
  get turnLead(): number {
    return this.live ? this.handTurnAsked - this.handTurn.value : 0;
  }

  /**
   * Takes the camera as it stands, at rest: the next steps lead from there to the target. What a hand had added is
   * taken as part of where the camera stands.
   */
  seed(from: ChasePose, target: Pick<ChaseTarget, "lng" | "lat" | "hand">): void {
    const hand = target.hand ?? NO_HAND;
    this.east.set(from.lng - target.lng);
    this.north.set(from.lat - target.lat);
    this.zoom.set(from.zoom);
    this.pitch.set(from.pitch - hand.tilt);
    this.bearing.set(from.bearing - hand.turn);
    this.handTurn.set(hand.turn);
    this.handTilt.set(hand.tilt);
    this.handTurnAsked = hand.turn;
    this.top.set(from.padding.top);
    this.bottom.set(from.padding.bottom);
    this.left.set(from.padding.left);
    this.right.set(from.padding.right);
    this.live = true;
    this.last = { lng: target.lng, lat: target.lat };
    this.pace = undefined;
    this.gliding = false;
  }

  release(): void {
    this.live = false;
  }

  /**
   * What a hand had added becomes part of the view itself: the camera stays as it is, and the caller, who starts its
   * hand offsets from nothing again, lets the slow springs carry it to the next view.
   */
  settleHand(): void {
    this.bearing.value += this.handTurn.value;
    this.bearing.velocity += this.handTurn.velocity;
    this.pitch.value += this.handTilt.value;
    this.pitch.velocity += this.handTilt.velocity;
    this.handTurn.set(0);
    this.handTilt.set(0);
    this.handTurnAsked = 0;
  }

  /**
   * The point the camera centres moves by `shift` in the next target for a reason other than the train running (a
   * new anchor, a train that turned round): the camera stays where it is and glides to the new point.
   */
  absorb(shift: { readonly lng: number; readonly lat: number }): void {
    if (!this.live) return;
    this.east.value -= shift.lng;
    this.north.value -= shift.lat;
    this.gliding = true;
    if (this.last) this.last = { lng: this.last.lng + shift.lng, lat: this.last.lat + shift.lat };
  }

  /**
   * The camera of this frame, `dt` seconds after the last one; `cut` puts it on the target at once. `gapS` is the
   * time since the last frame as it really passed, where `dt` was capped.
   */
  step(target: ChaseTarget, dt: number, cut = false, gapS = dt): ChasePose {
    const hand = target.hand ?? NO_HAND;
    if (cut) {
      const there = {
        lng: target.lng,
        lat: target.lat,
        zoom: target.zoom,
        pitch: target.pitch + hand.tilt,
        bearing: normalBearing(target.bearing + hand.turn),
        padding: target.padding,
      };
      this.seed(there, target);
      return there;
    }
    const seconds = Math.max(0, dt);
    this.takeJump(target, gapS);
    const metresEast = METRES_PER_DEGREE * Math.cos(target.lat * RADIANS);
    const away = Math.hypot(this.east.value * metresEast, this.north.value * METRES_PER_DEGREE);
    if (away < GLIDE_DONE_M) this.gliding = false;
    const centreRate = this.gliding ? GLIDE_RATE : (target.centreRate ?? CENTRE_RATE);
    const east = this.east.step(0, centreRate, seconds);
    const north = this.north.step(0, centreRate, seconds);
    const wanted = this.bearing.value + shortestTurn(this.bearing.value, target.bearing);
    const bearing = this.bearing.step(wanted, BEARING_RATE, seconds, BEARING_MAX_DEG_PER_S);
    this.handTurnAsked = hand.turn;
    const turn = this.handTurn.step(hand.turn, HAND_RATE, seconds, HAND_TURN_MAX_DEG_PER_S);
    const tilt = this.handTilt.step(hand.tilt, HAND_RATE, seconds);
    const padding = target.padding;
    return {
      lng: target.lng + east,
      lat: target.lat + north,
      zoom: this.zoom.step(target.zoom, ZOOM_RATE, seconds, ZOOM_MAX_PER_S),
      pitch: this.pitch.step(target.pitch, PITCH_RATE, seconds) + tilt,
      bearing: normalBearing(bearing + turn),
      padding: {
        top: this.top.step(padding.top, PADDING_RATE, seconds, PADDING_MAX_PX_PER_S),
        bottom: this.bottom.step(padding.bottom, PADDING_RATE, seconds, PADDING_MAX_PX_PER_S),
        left: this.left.step(padding.left, PADDING_RATE, seconds, PADDING_MAX_PX_PER_S),
        right: this.right.step(padding.right, PADDING_RATE, seconds, PADDING_MAX_PX_PER_S),
      },
    };
  }

  private takeJump(target: ChaseTarget, gapS: number): void {
    const last = this.last;
    this.last = { lng: target.lng, lat: target.lat };
    if (!last) return;
    const east = (target.lng - last.lng) * Math.cos(target.lat * RADIANS);
    const moved = Math.hypot(east, target.lat - last.lat) * METRES_PER_DEGREE;
    const pace = this.pace;
    const jumped =
      pace !== undefined &&
      gapS > 0 &&
      gapS < ON_TIME_S &&
      moved > Math.max(JUMP_MIN_M, JUMP_PACE_FACTOR * pace * gapS) &&
      moved <= JUMP_MAX_M;
    if (gapS > 0) this.pace = moved / gapS;
    if (!jumped) return;
    this.east.value += last.lng - target.lng;
    this.north.value += last.lat - target.lat;
    this.gliding = true;
  }
}
