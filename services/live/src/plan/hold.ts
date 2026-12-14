import {
  createLegState,
  createTargetState,
  evaluateLeg,
  evaluatePlan,
  FEASIBLE_ACCELERATION,
  fitLeg,
  MIN_LEG_DURATION,
  type MotionPlan,
  minimumLegDuration,
  type TrainDynamics,
} from "@gerlines/geo";
import type { Category } from "@gerlines/live-frame";
import { centimetre } from "../model.ts";

/** Delay (s) of the next arrival above which a train mid-leg holds at the approach (D-038 item 4). */
export const HOLD_THRESHOLD_S = 30;
/** Holds shorter than this (s) are not worth a stop: plain refit. */
export const MIN_HOLD_S = 10;
/** A hold point closer than this (m) to the station absorbs the delay as dwell instead. */
export const HOLD_STATION_MARGIN_M = 50;

/** Hold distance H before the station in metres: 1,500 m for hsr, ld and night, 800 m otherwise. */
export function approachDistance(category: Category): number {
  return category === "hsr" || category === "ld" || category === "night" ? 1500 : 800;
}

export interface HoldContext {
  /** The published plan as clients build it. */
  readonly plan: MotionPlan;
  readonly dynamics: TrainDynamics;
  readonly approach: number;
  /** Update time t_u (Unix seconds, after fromDeparture). */
  readonly now: number;
  /** The last plan stop the train departed (a station or an earlier hold point). */
  readonly fromS: number;
  readonly fromDeparture: number;
  /** The next station and its new arrival (Unix seconds). */
  readonly nextS: number;
  readonly newArrival: number;
}

export type HoldDecision =
  | { readonly kind: "refit" }
  | { readonly kind: "absorb" }
  | {
      readonly kind: "hold";
      readonly s: number;
      readonly arrival: number;
      readonly departure: number;
    };

const REFIT: HoldDecision = { kind: "refit" };
const ABSORB: HoldDecision = { kind: "absorb" };
const ITERATIONS = 80;
/** A hold fit keeps the target of the train within this (m) of where the published plan has it. */
const KEPT_M = 0.01;

/** The shortest time (s) the client draws a leg in, at the category's speed (buildMotionPlan's floor). */
export function shortestLeg(length: number, dynamics: TrainDynamics): number {
  return Math.max(
    MIN_LEG_DURATION,
    minimumLegDuration(length, dynamics, undefined, FEASIBLE_ACCELERATION),
  );
}

/**
 * "Hold at the approach" (D-038 item 4): when a train mid-leg learns of a later arrival, its
 * target keeps the position it has under the published plan at t_u and brakes to a hold point at
 * least its braking distance ahead and no closer than H to the station, stands there, and runs the
 * rest in the nominal minimum time so it arrives at the new time. Returns the hold stop (arc rounded
 * to the centimetre, whole-second times), or absorb (too close: keep the arrival, lengthen the
 * dwell), or refit (the hold would be shorter than MIN_HOLD_S or cannot be fitted).
 *
 * A train that still accelerates is at the same place under every leg that cruises at least as fast
 * as it runs now, so its place alone does not name the leg to the hold point: it is the one that
 * cruises like the published leg. The hold point lies at most what a train runs in one second from
 * the place chosen for it (the whole-second arrival), so never a crawl away from the station.
 */
export function holdAtApproach(context: HoldContext): HoldDecision {
  const { dynamics, now, fromS, fromDeparture, nextS, newArrival } = context;
  if (!(now > fromDeparture)) return REFIT;
  const target = createTargetState();
  evaluatePlan(context.plan, now, target);
  const sU = target.s;
  const vU = target.v;
  if (!(sU > fromS + 0.01 && sU < nextS)) return REFIT;
  const braking = sU + (vU * vU) / (2 * dynamics.deceleration);
  const sH = Math.max(braking, nextS - context.approach);
  if (sH >= nextS - HOLD_STATION_MARGIN_M) return ABSORB;
  const state = createLegState();
  const position = (arrival: number, s: number): number => {
    evaluateLeg(fitLeg(fromS, s, fromDeparture, arrival, dynamics), now, state);
    return state.s;
  };
  const fit: HoldFit = { context, sU, sH, position };
  const fitted = holdPointAtPublishedCruise(fit, target.leg) ?? holdPointByPlace(fit);
  if (!fitted) return REFIT;
  const run = minimumLegDuration(
    nextS - fitted.s,
    dynamics,
    undefined,
    Math.max(dynamics.acceleration, dynamics.deceleration),
  );
  const departure = Math.floor(newArrival - run);
  if (departure - fitted.arrival < MIN_HOLD_S) return REFIT;
  return { kind: "hold", s: fitted.s, arrival: fitted.arrival, departure };
}

interface HoldFit {
  readonly context: HoldContext;
  /** Where the published plan has the train at now, which every fit keeps. */
  readonly sU: number;
  /** The place chosen for the hold point. */
  readonly sH: number;
  /** Where a leg from the stop the train left to s, arriving at `arrival`, has the train at now. */
  readonly position: (arrival: number, s: number) => number;
}

interface HoldPoint {
  readonly s: number;
  readonly arrival: number;
}

function nominalCoefficient(dynamics: TrainDynamics): number {
  return 1 / (2 * dynamics.acceleration) + 1 / (2 * dynamics.deceleration);
}

/** The value between `inside` and `outside` up to which `holds` is true (true at `inside`). */
function boundary(inside: number, outside: number, holds: (value: number) => boolean): number {
  let kept = inside;
  let refused = outside;
  for (let i = 0; i < ITERATIONS; i++) {
    const middle = (kept + refused) / 2;
    if (holds(middle)) kept = middle;
    else refused = middle;
  }
  return kept;
}

/**
 * The hold point of a train that still accelerates on the published leg: the leg to it cruises like
 * the published leg (or peaks at the highest speed a leg that short reaches at the category's
 * accelerations) and ends on a whole second. Undefined once the train cruises or brakes, where its
 * place names the leg, and when no such leg keeps the target.
 */
function holdPointAtPublishedCruise(fit: HoldFit, legIndex: number): HoldPoint | undefined {
  const { context, sU, sH, position } = fit;
  const { fromS, fromDeparture, dynamics, now } = context;
  const leg = context.plan.legs[legIndex];
  if (!leg || !(now < leg.accelerationEnd) || !(leg.cruiseSpeed > 0)) return undefined;
  const nominal = nominalCoefficient(dynamics);
  const length = sH - fromS;
  const cruise = Math.min(leg.cruiseSpeed, Math.sqrt(length / nominal));
  const arrival = fromDeparture + length / cruise + nominal * cruise;
  if (Math.abs(position(arrival, sH) - sU) > KEPT_M) return undefined;
  const reached = (whole: number): HoldPoint | undefined => {
    const time = whole - fromDeparture;
    if (!(time > 0)) return undefined;
    const run =
      cruise <= time / (2 * nominal)
        ? cruise * time - nominal * cruise * cruise
        : (time * time) / (4 * nominal);
    return checkedHoldPoint(centimetre(fromS + run), whole, fit);
  };
  return reached(Math.round(arrival)) ?? reached(Math.floor(arrival));
}

/**
 * The hold point of a train whose place names the leg: the latest leg to sH that does not leave the
 * target behind, its arrival on a whole second and the hold point moved for that.
 */
function holdPointByPlace(fit: HoldFit): HoldPoint | undefined {
  const { context, sU, sH, position } = fit;
  const { fromS, fromDeparture, dynamics, now } = context;
  const lowest = Math.max(fromDeparture + shortestLeg(sH - fromS, dynamics), now + 1);
  if (position(lowest, sH) < sU) return undefined;
  let later = lowest + 60;
  while (position(later, sH) > sU) {
    later = lowest + 2 * (later - lowest);
    if (later - lowest > 86_400) return undefined;
  }
  const arrival = boundary(lowest, later, (at) => position(at, sH) > sU);
  return holdPointNearest(Math.round(arrival), fit) ?? holdPointNearest(Math.floor(arrival), fit);
}

/**
 * With the arrival fixed to whole seconds, the hold point nearest to sH that keeps the target at sU
 * at now: a little before sH when the leg to sH would run ahead, a little after it when it would
 * fall behind.
 */
function holdPointNearest(arrival: number, fit: HoldFit): HoldPoint | undefined {
  const { context, sU, sH, position } = fit;
  const reach = context.dynamics.maxSpeed;
  const at = position(arrival, sH);
  if (at > sU) {
    const nearer = Math.max(sU, sH - reach);
    if (position(arrival, nearer) > sU) return undefined;
    const s = boundary(nearer, sH, (middle) => position(arrival, middle) <= sU);
    return checkedHoldPoint(centimetre(s), arrival, fit);
  }
  if (at < sU) {
    const further = Math.min(context.nextS - HOLD_STATION_MARGIN_M, sH + reach);
    if (!(further > sH) || position(arrival, further) < sU) return undefined;
    const s = boundary(further, sH, (middle) => position(arrival, middle) >= sU);
    return checkedHoldPoint(centimetre(s), arrival, fit);
  }
  return checkedHoldPoint(centimetre(sH), arrival, fit);
}

/**
 * The hold point when it is one: ahead of the train, before the station margin, at most what a train
 * runs in one second from sH, reachable by its arrival, and with the target kept where it is.
 */
function checkedHoldPoint(s: number, arrival: number, fit: HoldFit): HoldPoint | undefined {
  const { context, sU, sH, position } = fit;
  const { fromS, fromDeparture, nextS, dynamics, now } = context;
  if (!(arrival > now) || s <= sU || s > nextS - HOLD_STATION_MARGIN_M) return undefined;
  if (Math.abs(s - sH) > dynamics.maxSpeed + KEPT_M) return undefined;
  if (arrival < fromDeparture + shortestLeg(s - fromS, dynamics)) return undefined;
  if (Math.abs(position(arrival, s) - sU) > KEPT_M) return undefined;
  return { s, arrival };
}
