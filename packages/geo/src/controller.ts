/**
 * Display controller settings. Times in seconds, speeds in m/s, accelerations in m/s^2, distances
 * in ground metres.
 */
export interface ControllerParams {
  readonly gainTime: number;
  readonly accelerationLimit: number;
  readonly topSpeedFactor: number;
  readonly chaseSpeedFactor: number;
  readonly chaseDistance: number;
  readonly lagTimeout: number;
  readonly catchUpDeceleration: number;
  readonly aheadSpeedFraction: number;
  readonly brakingDeceleration: number;
  readonly crossfadeDistance: number;
  readonly passedStopTolerance: number;
  readonly originMoveTolerance: number;
  readonly fadeOutDuration: number;
  readonly fadeInDuration: number;
  readonly maxStep: number;
  readonly resyncGap: number;
}

/**
 * gainTime, accelerationLimit, the speed factors, crossfadeDistance and the fades follow
 * docs/architecture.md section 8.1. The display is drawn at most topSpeedFactor times the top speed
 * of the leg it is in (Leg.topSpeed: the category's top speed or the leg's speed limit), whatever
 * its target's speed, so it runs to a target that waits at a stop instead of crawling and is never
 * drawn far above what the train can do there (D-119). While it is more than chaseDistance (ground
 * metres) behind, the bound is chaseSpeedFactor times that top speed, and a display that has been
 * that far behind for lagTimeout (seconds on the plan clock) is crossfaded to its target (reason
 * lag), the fade-out ending at that time: no train is shown further behind for longer. catchUpDeceleration limits
 * the error term to sqrt(2 d |e|) so a
 * large error is closed without overshoot under the acceleration limit (Infinity gives the plain
 * linear term). aheadSpeedFraction keeps a display that is ahead of its target at no less than this
 * fraction of the target speed (0, the architecture default, lets it stop and wait).
 * brakingDeceleration shapes the approach to a stop the display must not pass; it stays below
 * accelerationLimit so the limited speed can follow it. A target that gets further than
 * crossfadeDistance away between updates (only possible with plans built outside buildMotionPlan's
 * feasibility floor) is crossfaded too. passedStopTolerance (ground metres) is how far a display
 * may be drawn past the stop its target heads to or dwells at: an update after which the display,
 * braking at accelerationLimit, would come to rest further past that stop is crossfaded (reason
 * stop); 25 m is one coach length, far below the uncertainty of a stop point on the track.
 * originMoveTolerance (ground metres) is how far the first stop of a train that has not left it may
 * move, and how far from it the resting display may be, before the update is crossfaded as a start:
 * the train appears at its new origin instead of being driven there; also one coach length.
 * fadeOutDuration, fadeInDuration and resyncGap are wall-clock seconds (MotionFleet.timeScale).
 * maxStep is the largest integration step on the plan clock; a frame gap above resyncGap (a hidden
 * tab) moves the train to its target with a fade-in.
 */
export const DEFAULT_CONTROLLER: ControllerParams = {
  gainTime: 4,
  accelerationLimit: 1.2,
  topSpeedFactor: 1.1,
  chaseSpeedFactor: 1.25,
  chaseDistance: 1000,
  lagTimeout: 60,
  catchUpDeceleration: 0.96,
  aheadSpeedFraction: 0,
  brakingDeceleration: 1.0,
  crossfadeDistance: 3000,
  passedStopTolerance: 25,
  originMoveTolerance: 25,
  fadeOutDuration: 0.25,
  fadeInDuration: 0.25,
  maxStep: 0.05,
  resyncGap: 5,
};

/**
 * Why a train was faded out and back in: it appeared, or the first stop of a train that had not
 * left it moved (start: it appears where it now starts), its error exceeded crossfadeDistance
 * (distance), its shape changed (shape), the display had already passed the stop its target is
 * heading to or dwelling at, so it would have to wait there (stop), frames stopped for longer
 * than resyncGap (gap), its display or target state was not finite (invalid: the train is
 * resynchronised at once, and stays hidden with s NaN while its target is not finite), or it stayed
 * more than chaseDistance behind its target for lagTimeout (lag).
 */
export type CrossfadeReason = "start" | "distance" | "shape" | "stop" | "gap" | "invalid" | "lag";

/**
 * What `MotionFleet.refine` did with a shape of the same track: nothing (`same`, the slot has it),
 * took it at once under a train that is not visible (`swapped`), took it and lets the drawn point
 * glide onto it (`glide`), or fades the train out to take it while hidden (`hidden`).
 */
export type RefineResult = "same" | "swapped" | "glide" | "hidden";

/**
 * error: target minus display arc length in metres at the slot's own time before the update; NaN
 * when the shape changes (arc lengths on two shapes do not compare) or a state is not finite.
 * crossfade: why the update fades the train out and in, undefined when it is blended.
 */
export interface UpdateResult {
  readonly error: number;
  readonly crossfade: CrossfadeReason | undefined;
}
