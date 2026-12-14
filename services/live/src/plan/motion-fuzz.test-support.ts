import {
  ContinuityMeter,
  type ControllerParams,
  type CrossfadeReason,
  createShape,
  DEFAULT_CONTINUITY,
  DEFAULT_CONTROLLER,
  FEASIBLE_ACCELERATION,
  lonLatToMercator,
  MotionFleet,
  type MotionPlan,
  minimumLegDuration,
  type Shape,
  type TrainDynamics,
} from "@gerlines/geo";
import { dynamicsFor, motionPlanOf } from "@gerlines/geo/client-plan";
import {
  decodeKeyframe,
  encodeKeyframe,
  frameToObject,
  type TripRecord,
} from "@gerlines/live-frame";
import { livePlanFromRecord } from "../engine/engine.ts";
import { stopsOf } from "../evidence/continuity.ts";
import { centimetre, type StaticRun } from "../model.ts";
import type { HeldForecast, SourceView } from "../realtime/store.ts";
import {
  addPlanStats,
  buildPlan,
  createPlanStats,
  type LivePlan,
  motionOfPlan,
  mustEmit,
  type PlanStats,
  type PlanStopState,
  targetOf,
  tripRecordOf,
} from "./trip-plan.ts";

const T = 1_793_000_000;
const CATEGORIES = ["hsr", "ld", "reg", "sbahn", "rfast", "night"] as const;
const DISPLAY_STEPS_PER_SECOND = 4;
const SEGMENT_MERCATOR_M = 600;
/** A change of plan may put the target of a train under way back by no more than this (m). */
export const BACKWARD_TOLERANCE_M = 1;

/** What a run of random trips counted. Distances in metres, times in seconds, speeds as a share of the category's top speed. */
export interface FuzzTally {
  seed: number;
  trials: number;
  plans: number;
  /** Plans that put the target of a train under way back by more than BACKWARD_TOLERANCE_M. */
  backward: number;
  maxBackward: number;
  backwardOver3km: number;
  /** Plans that put the target of a train that has not left its first stop somewhere before it. */
  backwardBeforeStart: number;
  overspeedLegs: number;
  overAccelerationLegs: number;
  /** Published plans with a leg the client would have to give more time. */
  plansTheClientRetimes: number;
  sourceSwitches: number;
  sourceSilences: number;
  restarts: number;
  /** Restarts whose frame record did not read back as a plan. */
  restartsLost: number;
  /** Plans the frame encoder refused (the engine then leaves the trip out of the frames). */
  recordsRefused: number;
  /** Largest distance (m) at the time of a plan between the engine's target and the one a client builds from the frame. */
  maxClientPlanGap: number;
  /**
   * Display steps whose speed rose above the bound the fleet held at that step or the one before,
   * by more than its acceleration limit allows within one step (a step spans several of the fleet's,
   * and the bound may change in between).
   */
  stepsAboveTheFleetBound: number;
  maxDisplaySpeedRatio: number;
  /** The longest time a visible display stayed more than the chase distance behind its target. */
  longestLagSeconds: number;
  /** Hidden moves of the display by reason. */
  swaps: Record<CrossfadeReason, number>;
  /** The continuity meter over every drawn step: jumps, stalls, backward steps, visible swaps, steps off the track. */
  jumps: number;
  stalls: number;
  displayBackward: number;
  visibleSwaps: number;
  offTrack: number;
  /** Trips still drawn four hours after their last scheduled departure. */
  unfinished: number;
  stats: PlanStats;
  firstBackward: string | null;
  firstUnfinished: string | null;
}

export function createFuzzTally(seed = 0): FuzzTally {
  return {
    seed,
    trials: 0,
    plans: 0,
    backward: 0,
    maxBackward: 0,
    backwardOver3km: 0,
    backwardBeforeStart: 0,
    overspeedLegs: 0,
    overAccelerationLegs: 0,
    plansTheClientRetimes: 0,
    sourceSwitches: 0,
    sourceSilences: 0,
    restarts: 0,
    restartsLost: 0,
    recordsRefused: 0,
    maxClientPlanGap: 0,
    stepsAboveTheFleetBound: 0,
    maxDisplaySpeedRatio: 0,
    longestLagSeconds: 0,
    swaps: { start: 0, distance: 0, shape: 0, stop: 0, gap: 0, invalid: 0, lag: 0 },
    jumps: 0,
    stalls: 0,
    displayBackward: 0,
    visibleSwaps: 0,
    offTrack: 0,
    unfinished: 0,
    stats: createPlanStats(),
    firstBackward: null,
    firstUnfinished: null,
  };
}

export interface FuzzOptions {
  readonly holdRule?: boolean;
  readonly controller?: ControllerParams;
}

type Random = () => number;

function generator(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

interface Scenario {
  readonly run: StaticRun;
  readonly dynamics: TrainDynamics;
  readonly length: number;
  readonly shape: Shape;
  readonly lastDeparture: number;
}

/** A track that winds east from Frankfurt, long enough for `needed` metres, its arc length from its own geometry. */
function windingShape(needed: number): Shape {
  const origin = lonLatToMercator(8.68, 50.11);
  const x = [origin.x];
  const y = [origin.y];
  for (let i = 0; i * 0.6 * SEGMENT_MERCATOR_M < needed + 2 * SEGMENT_MERCATOR_M; i++) {
    const heading = 0.6 * Math.sin(i / 7);
    x.push((x[i] as number) + SEGMENT_MERCATOR_M * Math.cos(heading));
    y.push((y[i] as number) + SEGMENT_MERCATOR_M * Math.sin(heading));
  }
  return createShape({ x, y });
}

function scenario(random: Random): Scenario {
  const category = CATEGORIES[Math.floor(random() * CATEGORIES.length)] ?? "reg";
  const dynamics = dynamicsFor(category);
  const count = 3 + Math.floor(random() * 5);
  const arcs: number[] = [];
  const arrivals: number[] = [];
  const departures: number[] = [];
  let s = 500;
  let t = T;
  for (let j = 0; j < count; j++) {
    arcs.push(centimetre(s));
    arrivals.push(t - (j === 0 ? 60 : 0));
    const dwell = j === count - 1 ? 0 : Math.floor(random() * 120);
    departures.push(t + dwell);
    const leg = 800 + random() * random() * 60_000;
    s += random() < 0.05 ? -random() * 300 : leg;
    t += dwell + Math.ceil(leg / (dynamics.maxSpeed * (0.5 + random() * 0.45)) + 60);
  }
  const shape = windingShape(Math.max(...arcs) + 500);
  const passThrough = new Uint8Array(count);
  for (let j = 1; j < count - 1; j++) if (random() < 0.1) passThrough[j] = 1;
  const run: StaticRun = {
    instanceId: "00000000-0000-5000-8000-000000000001",
    serviceDate: "2026-10-25",
    feedVersionId: 1,
    tripKey: "t",
    category,
    categoryCode: category,
    foreign: false,
    line: "X",
    trainNumber: 1,
    shortName: "1",
    operatorId: null,
    patternId: "p",
    stopPlaces: arcs.map((_, j) => `p${j}`),
    arrivals: Float64Array.from(arrivals),
    departures: Float64Array.from(departures),
    passThrough,
    shape: {
      shapeNo: 1,
      hash: "ab".repeat(32),
      length: shape.length,
      stopArcs: Float64Array.from(arcs),
      qaStatus: "pass",
    },
    gap: null,
  };
  return {
    run,
    dynamics,
    length: shape.length,
    shape,
    lastDeparture: departures[count - 1] as number,
  };
}

/** One report of a source: a delay per stop with noise, missing rows, missing times, cancellations. */
function report(random: Random, run: StaticRun, delay: number, now: number) {
  const rows = new Map<number, HeldForecast>();
  for (let j = 0; j < run.arrivals.length; j++) {
    if (random() < 0.15) continue;
    const d = delay + Math.round((random() - 0.5) * (random() < 0.2 ? 900 : 40));
    const noDeparture = random() < 0.1;
    const noArrival = !noDeparture && random() < 0.1;
    rows.set(j, {
      observedAt: now,
      predictedArrival: noArrival ? null : (run.arrivals[j] as number) + d,
      predictedDeparture: noDeparture ? null : (run.departures[j] as number) + d,
      arrivalDelay: noArrival ? null : d,
      departureDelay: noDeparture ? null : d,
      cancelled: random() < 0.08,
      explicit: true,
      stopPlaceId: run.stopPlaces[j] as string,
    });
  }
  return rows;
}

/** The plan's trip record as a client reads it from a frame, undefined when the encoder refuses it. */
function throughAFrame(run: StaticRun, plan: LivePlan, now: number): TripRecord | undefined {
  try {
    const frame = encodeKeyframe({
      kind: "keyframe",
      sequence: 1,
      timetableVersion: 1,
      shapeEpoch: 1,
      timeBase: now,
      trips: [tripRecordOf(1, run, plan)],
    });
    return frameToObject(decodeKeyframe(frame)).trips[0];
  } catch {
    return undefined;
  }
}

function describe(stops: readonly PlanStopState[]): string {
  return stops
    .map(
      (stop) =>
        `${stop.stopIndex}@${Math.round(stop.s)} ${stop.arrival - T}/${stop.departure - T}${stop.cancelled ? " X" : ""}${stop.retimed ? " R" : ""}`,
    )
    .join(", ");
}

function checkTimes(plan: LivePlan, scene: Scenario, tally: FuzzTally): void {
  const served = plan.stops.filter((stop) => !stop.cancelled);
  const clamp = (s: number) => Math.min(Math.max(s, 0), scene.length);
  let reach = clamp((served[0] as PlanStopState).s);
  let retimed = false;
  for (let i = 1; i < served.length; i++) {
    const stop = served[i] as PlanStopState;
    const before = served[i - 1] as PlanStopState;
    const s = Math.max(reach, clamp(stop.s));
    const needed = Math.max(
      1,
      minimumLegDuration(s - reach, scene.dynamics, undefined, FEASIBLE_ACCELERATION),
    );
    if (stop.arrival < before.departure + needed - 1e-9 || stop.departure < stop.arrival) {
      retimed = true;
    }
    reach = s;
  }
  if (retimed) tally.plansTheClientRetimes++;
}

function checkLegs(motion: MotionPlan, dynamics: TrainDynamics, tally: FuzzTally): void {
  for (const leg of motion.legs) {
    if (leg.cruiseSpeed > dynamics.maxSpeed * (1 + 1e-9)) tally.overspeedLegs++;
    const strongest = Math.max(leg.acceleration, leg.deceleration);
    if (leg.kind !== "hold" && strongest > FEASIBLE_ACCELERATION + 1e-6) {
      tally.overAccelerationLegs++;
    }
  }
}

interface Change {
  readonly trial: number;
  readonly now: number;
  readonly published: LivePlan;
  readonly publishedMotion: MotionPlan;
  readonly next: LivePlan;
  readonly motion: MotionPlan;
}

function checkTarget(change: Change, scene: Scenario, tally: FuzzTally): void {
  const before = targetOf(change.publishedMotion, change.now);
  const after = targetOf(change.motion, change.now);
  const back = before - after;
  if (back <= BACKWARD_TOLERANCE_M) return;
  const origin = change.published.stops.find((stop) => !stop.cancelled) as PlanStopState;
  if (before <= origin.s + 1) {
    tally.backwardBeforeStart++;
    return;
  }
  tally.backward++;
  tally.maxBackward = Math.max(tally.maxBackward, back);
  if (back > 3000) tally.backwardOver3km++;
  tally.firstBackward ??= `seed ${tally.seed} trial ${change.trial} ${scene.run.category} now ${change.now - T}: ${before.toFixed(2)} to ${after.toFixed(2)} | ${describe(change.published.stops)} | ${describe(change.next.stops)}`;
}

/**
 * The train as a client draws it: one slot of a fleet on a winding shape, stepped at
 * DISPLAY_STEPS_PER_SECOND, every step judged by the continuity meter and against the fleet's own
 * speed bound.
 */
class Display {
  private readonly fleet: MotionFleet;
  private readonly scene: Scenario;
  private readonly tally: FuzzTally;
  private meter: ContinuityMeter | null = null;
  private slot = -1;
  private previousV = 0;
  private previousBound = 0;
  private previousSwaps = 0;
  private lagFrom = Number.NaN;

  constructor(scene: Scenario, tally: FuzzTally, controller: ControllerParams) {
    this.fleet = new MotionFleet(controller);
    this.scene = scene;
    this.tally = tally;
  }

  take(motion: MotionPlan, now: number): void {
    if (this.slot >= 0) {
      this.fleet.update(this.slot, motion, now);
      return;
    }
    this.slot = this.fleet.add(this.scene.shape, motion, now);
    this.meter = new ContinuityMeter(DEFAULT_CONTINUITY, this.scene.shape);
    this.previousV = this.fleet.v[this.slot] as number;
    this.previousSwaps = this.fleet.swaps[this.slot] as number;
  }

  leave(): void {
    if (this.slot < 0) return;
    this.fold();
    this.fleet.remove(this.slot);
    this.slot = -1;
    this.lagFrom = Number.NaN;
  }

  advance(from: number, seconds: number): void {
    if (this.slot < 0) return;
    for (let k = 1; k <= seconds * DISPLAY_STEPS_PER_SECOND; k++) {
      const t = from + k / DISPLAY_STEPS_PER_SECOND;
      this.fleet.advanceSlot(this.slot, t);
      this.observe(t);
    }
  }

  /** Adds the meter's counts of the train drawn so far to the tally. */
  fold(): void {
    const report = this.meter?.report();
    this.meter = null;
    if (!report) return;
    this.tally.jumps += report.jumps;
    this.tally.stalls += report.stalls;
    this.tally.displayBackward += report.backwardSteps;
    this.tally.visibleSwaps += report.visibleSwaps;
    this.tally.offTrack += report.offTrackFrames;
  }

  private observe(t: number): void {
    const { fleet, slot, tally } = this;
    const alpha = fleet.alpha[slot] as number;
    const swaps = fleet.swaps[slot] as number;
    const swapped = swaps !== this.previousSwaps;
    if (swapped) tally.swaps[fleet.lastCrossfade(slot)]++;
    this.meter?.observe(
      t,
      fleet.x[slot] as number,
      fleet.y[slot] as number,
      alpha,
      fleet.s[slot] as number,
      swapped,
    );
    this.observeSpeed(swapped);
    this.observeLag(t, alpha);
    this.previousSwaps = swaps;
  }

  private observeSpeed(swapped: boolean): void {
    const { fleet, slot, tally } = this;
    const v = fleet.v[slot] as number;
    const bound = fleet.speedCeiling[slot] as number;
    const rising = !swapped && v > this.previousV;
    const slack = fleet.params.accelerationLimit / DISPLAY_STEPS_PER_SECOND;
    if (rising && v > Math.max(bound, this.previousBound) + slack) tally.stepsAboveTheFleetBound++;
    this.previousBound = bound;
    if (rising) {
      tally.maxDisplaySpeedRatio = Math.max(
        tally.maxDisplaySpeedRatio,
        v / this.scene.dynamics.maxSpeed,
      );
    }
    this.previousV = v;
  }

  private observeLag(t: number, alpha: number): void {
    const { fleet, slot, tally } = this;
    const lag = (fleet.targetS[slot] as number) - (fleet.s[slot] as number);
    if (!(alpha > 0 && lag > fleet.params.chaseDistance)) {
      this.lagFrom = Number.NaN;
      return;
    }
    if (Number.isNaN(this.lagFrom)) this.lagFrom = t;
    tally.longestLagSeconds = Math.max(tally.longestLagSeconds, t - this.lagFrom);
  }
}

/**
 * One random trip from before its start until the engine ends it. Two sources that disagree by up
 * to five minutes: the one in use reports again at every second step on average (delays that drift,
 * noise per stop, rows and times left out, cancellations), the engine switches to the other now
 * and then, and a source may fall silent until its next report. The engine plans at steps of 1 to
 * 45 s, sometimes after a restart from its own frame, and a display follows every plan. A trip the
 * source cancels leaves the display and the published plan, as it leaves the frames.
 */
class Trip {
  private readonly index: number;
  private readonly seed: number;
  private readonly tally: FuzzTally;
  private readonly holdRule: boolean;
  private readonly random: Random;
  private readonly scene: Scenario;
  private readonly display: Display;
  private readonly stats = createPlanStats();
  private readonly delays = [0, 0];
  private active = 0;
  private published: LivePlan | null = null;
  private publishedMotion: MotionPlan | null = null;
  private keptWholeSince: number | null = null;
  private rows = new Map<number, HeldForecast>();
  private frozen = false;
  private now = T - 120;

  constructor(index: number, seed: number, tally: FuzzTally, options: FuzzOptions) {
    this.index = index;
    this.seed = seed;
    this.tally = tally;
    this.holdRule = options.holdRule ?? true;
    this.random = generator(seed);
    this.scene = scenario(this.random);
    this.display = new Display(this.scene, tally, options.controller ?? DEFAULT_CONTROLLER);
  }

  run(): void {
    const end = this.scene.lastDeparture + 4 * 3600;
    let ended = false;
    this.tally.trials++;
    while (!ended && this.now < end) ended = this.tick();
    this.display.fold();
    addPlanStats(this.tally.stats, this.stats);
    if (ended || !this.published) return;
    this.tally.unfinished++;
    this.tally.firstUnfinished ??= `seed ${this.tally.seed} trial ${this.index} (${this.seed}) ${this.scene.run.category} now ${this.now - T}: ${describe(this.published.stops)}`;
  }

  /** One step of the engine and the display; true when the engine ended the trip. */
  private tick(): boolean {
    this.listen();
    if (this.published && this.random() < 0.01) this.restart();
    const outcome = buildPlan({
      run: this.scene.run,
      source: this.source(),
      now: this.now,
      published: this.published,
      publishedMotion: this.publishedMotion,
      keptWholeSince: this.keptWholeSince,
      holdRule: this.holdRule,
      stats: this.stats,
    });
    if (outcome.kind === "ended") return true;
    const keptWhole = outcome.kind === "plan" && outcome.keptWhole === true;
    this.keptWholeSince = keptWhole ? (this.keptWholeSince ?? this.now) : null;
    if (outcome.kind === "cancelled") this.leave();
    else if (mustEmit(this.published, outcome.plan)) this.publish(outcome.plan, outcome.motion);
    const step = 1 + Math.floor(this.random() * (this.frozen ? 30 : 45));
    this.display.advance(this.now, step);
    this.now += step;
    return false;
  }

  private source(): SourceView | undefined {
    if (this.rows.size === 0) return undefined;
    return { sourceId: `x${this.active}`, firstSeen: T, lastSeen: this.now, stops: this.rows };
  }

  private listen(): void {
    if (this.frozen) return;
    const { random, scene } = this;
    if (random() < 0.5) {
      this.delays[this.active] =
        (this.delays[this.active] as number) + Math.round((random() - 0.45) * 240);
      this.rows = report(random, scene.run, this.delays[this.active] as number, this.now);
    }
    if (random() < 0.03) this.switchSource();
    if (random() < 0.01) {
      this.rows = new Map();
      this.tally.sourceSilences++;
    }
    if (this.now > scene.lastDeparture + 1800) this.frozen = true;
  }

  private switchSource(): void {
    const other = 1 - this.active;
    this.delays[other] =
      (this.delays[this.active] as number) + Math.round((this.random() - 0.5) * 600);
    this.active = other;
    this.rows = report(this.random, this.scene.run, this.delays[other] as number, this.now);
    this.tally.sourceSwitches++;
  }

  /** The engine starts again from its own frame: the plan is what the frame's trip record reads back as. */
  private restart(): void {
    const { run } = this.scene;
    const record = throughAFrame(run, this.published as LivePlan, this.now);
    const plan = record ? livePlanFromRecord(record, run) : null;
    this.tally.restarts++;
    this.keptWholeSince = null;
    if (!plan) {
      this.tally.restartsLost++;
      this.leave();
      return;
    }
    this.published = plan;
    this.publishedMotion = motionOfPlan(plan, run);
  }

  private leave(): void {
    this.display.leave();
    this.published = null;
    this.publishedMotion = null;
  }

  /**
   * A plan the engine emits: judged against the published one, sent through a frame as the engine
   * stages it, and drawn from what a client builds out of that frame and the shape's stop list.
   */
  private publish(next: LivePlan, built: MotionPlan | null | undefined): void {
    const { scene, tally, now, published, publishedMotion } = this;
    const motion = built ?? motionOfPlan(next, scene.run);
    if (!motion) throw new Error(`seed ${tally.seed} trial ${this.index}: a plan without motion`);
    tally.plans++;
    checkTimes(next, scene, tally);
    checkLegs(motion, scene.dynamics, tally);
    if (published && publishedMotion) {
      checkTarget(
        { trial: this.index, now, published, publishedMotion, next, motion },
        scene,
        tally,
      );
    }
    const drawn = this.clientPlan(next);
    if (!drawn) {
      tally.recordsRefused++;
      this.leave();
      return;
    }
    const gap = Math.abs(targetOf(drawn, now) - targetOf(motion, now));
    tally.maxClientPlanGap = Math.max(tally.maxClientPlanGap, gap);
    this.display.take(drawn, now);
    this.published = next;
    this.publishedMotion = motion;
  }

  private clientPlan(plan: LivePlan): MotionPlan | null {
    const { run, length } = this.scene;
    const record = throughAFrame(run, plan, this.now);
    if (!record || !run.shape) return null;
    return motionPlanOf(stopsOf(record, run.shape.stopArcs), run.category, length);
  }
}

/** `trials` random trips from one seed, counted into one tally. */
export function fuzzPlans(
  seed: number,
  trials: number,
  options: FuzzOptions = {},
  tally = createFuzzTally(seed),
): FuzzTally {
  for (let n = 0; n < trials; n++) {
    new Trip(n, (seed * 7919 + n * 104729) >>> 0, tally, options).run();
  }
  return tally;
}
