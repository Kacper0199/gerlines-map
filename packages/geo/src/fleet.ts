import {
  type ControllerParams,
  type CrossfadeReason,
  DEFAULT_CONTROLLER,
  type RefineResult,
  type UpdateResult,
} from "./controller.ts";
import { heightIntegral, meanHeightArrays } from "./height.ts";
import { groundDistance } from "./mercator.ts";
import {
  createTargetState,
  evaluateLegsAt,
  type MotionPlan,
  planEndedAt,
  type TargetState,
} from "./plan.ts";
import { LEG_STRIDE } from "./profile.ts";
import { createShapeSample, type Shape, type ShapeSample, sampleShapeArrays } from "./shape.ts";

/**
 * Floats per train in MotionFleet.writeHeads output: x, y relative to the origin (Web Mercator
 * metres times the scale argument), z (m), heading (radians, counterclockwise from east in the map
 * plane, from the smoothed shape tangent), opacity.
 */
export const HEAD_STRIDE = 5;

const REASONS: readonly CrossfadeReason[] = [
  "start",
  "distance",
  "shape",
  "stop",
  "gap",
  "invalid",
  "lag",
];
const GAP_REASON = REASONS.indexOf("gap");
const INVALID_REASON = REASONS.indexOf("invalid");
const LEG_S0 = 2;
const LEG_TOP_SPEED = 9;
const PHASE_NONE = 0;
const PHASE_OUT = 1;
const PHASE_IN = 2;
const PHASE_HIDDEN = 3;
/**
 * Floats of a slot's glide offset: how far the drawn point lay from its place on the new shape
 * when the glide began, east and north in the map plane and in height, the two components the
 * drawn heading differed by, and the share of the offset in the plane that is left.
 */
const SETTLE_STRIDE = 6;
const SETTLE_EAST = 0;
const SETTLE_NORTH = 1;
const SETTLE_UP = 2;
const SETTLE_HEADING = 3;
const SETTLE_REST = 5;
const INITIAL_CAPACITY = 16;
const FADE_ROUNDING = 1e-9;
/**
 * The glide of a refined slot (MotionFleet.refine). The offset between where the old shape drew
 * the train and where the new one does only ever shrinks, along its own direction. In height and
 * heading it follows a smoothstep, whose acceleration peaks at 6 d / T^2 for a distance d over a
 * time T: T is chosen for 12 m/s^2, a third of the 36 m/s^2 the continuity metric reads as a
 * jump, and kept between a quarter of a second and four seconds (wall clock), so 5 m take 1.6 s
 * and 0.5 m half a second. In the plane it follows the same smoothstep but gives up at most a
 * third of every metre the train runs. So in a step in which the train runs ds along its track,
 * the glide moves the drawn point by at most ds / 3 in whatever direction: the drawn point
 * always advances along the track, by two thirds of ds or more on a straight segment and still
 * by a sixth across a bend of up to 120 degrees, and a train that stands is drawn where it stood
 * until it runs on. Below a millimetre nothing glides.
 */
const SETTLE_ACCELERATION = 12;
const SETTLE_MIN_SECONDS = 0.25;
const SETTLE_MAX_SECONDS = 4;
const SETTLE_MIN_DISTANCE = 1e-3;
const SETTLE_RUN_SHARE = 1 / 3;
const SAME_TRACK_LENGTH = 1e-6;

function grownFloat64(source: Float64Array, capacity: number): Float64Array<ArrayBuffer> {
  const next = new Float64Array(capacity);
  next.set(source);
  return next;
}

function grownInt32(source: Int32Array, capacity: number): Int32Array<ArrayBuffer> {
  const next = new Int32Array(capacity);
  next.set(source);
  return next;
}

function grownUint8(source: Uint8Array, capacity: number): Uint8Array<ArrayBuffer> {
  const next = new Uint8Array(capacity);
  next.set(source);
  return next;
}

function stopsOutside(plan: MotionPlan, length: number): boolean {
  const data = plan.legData;
  for (let offset = 0; offset < data.length; offset += LEG_STRIDE) {
    const s0 = data[offset + 2] as number;
    const s1 = data[offset + 3] as number;
    if (s0 < 0 || s1 < 0 || s0 > length || s1 > length) return true;
  }
  return false;
}

function checkScale(scale: number): void {
  if (!(Number.isFinite(scale) && scale > 0)) {
    throw new RangeError(`scale must be finite and above 0, got ${scale}`);
  }
}

/** Keeps a target on [0, length]: a target outside stands still at the nearer end. */
function clampToShape(target: TargetState, length: number): void {
  if (target.s > length) {
    target.s = length;
    target.v = 0;
  } else if (target.s < 0) {
    target.s = 0;
    target.v = 0;
  }
  if (target.cap > length) target.cap = length;
  else if (target.cap < 0) target.cap = 0;
}

/**
 * Display state of many running trips in typed columns (one slot per trip), advanced frame by
 * frame along their shapes in arc length.
 *
 * Each plan gives a target (arc length and speed) at every time; the display follows it with a
 * speed command that is never negative and never above topSpeedFactor times the top speed of the
 * leg the display is in (chaseSpeedFactor while it is more than chaseDistance behind; the target's
 * own speed in the target's leg, should a plan built outside buildMotionPlan run faster), a limited
 * acceleration, and a cap at the stop the target is
 * heading to or dwelling at, so it never moves backwards and does not pass such a stop. When an
 * update moves that stop back within the display's braking distance, the display brakes at the
 * acceleration limit and comes to rest at most passedStopTolerance past it. An update that moves
 * the first stop of a train resting there before its departure fades it out and in at the new
 * origin (reason start), whatever the distance. Updates with an error
 * above crossfadeDistance, a new shape, or a stop the display would pass by more than that fade the
 * train out, move it to the new target while invisible (the frame of the move is drawn at alpha 0
 * at any frame rate) and fade it in. Targets are clamped to [0, shape length]. A shape of the same
 * track with other vertices (the full shape for a simplified one) replaces the old one with
 * `refine`: the arc length stays, and the drawn point glides to its new place, never backwards
 * along the track, or the train takes the shape while hidden when the two are far apart.
 *
 * Columns are public for reading (index by slot); they are reallocated when the fleet grows, so do
 * not keep references across add(). Typed columns keep per-frame state out of boxed object fields.
 */
export class MotionFleet {
  readonly params: ControllerParams;
  count = 0;
  /**
   * Plans passed to add or update with a stop outside [0, shape length]. Their targets are clamped
   * to the shape, so the head never leaves it; build plans with PlanInput.shapeLength to repair the
   * stops instead.
   */
  outOfRangePlans = 0;
  time = new Float64Array(INITIAL_CAPACITY);
  s = new Float64Array(INITIAL_CAPACITY);
  v = new Float64Array(INITIAL_CAPACITY);
  alpha = new Float64Array(INITIAL_CAPACITY);
  targetS = new Float64Array(INITIAL_CAPACITY);
  targetV = new Float64Array(INITIAL_CAPACITY);
  cap = new Float64Array(INITIAL_CAPACITY);
  /** The speed bound (m/s) the last control step held the display to. */
  speedCeiling = new Float64Array(INITIAL_CAPACITY);
  x = new Float64Array(INITIAL_CAPACITY);
  y = new Float64Array(INITIAL_CAPACITY);
  z = new Float64Array(INITIAL_CAPACITY);
  tangentX = new Float64Array(INITIAL_CAPACITY);
  tangentY = new Float64Array(INITIAL_CAPACITY);
  beyondEnd = new Float64Array(INITIAL_CAPACITY);
  swaps = new Int32Array(INITIAL_CAPACITY);
  alive = new Uint8Array(INITIAL_CAPACITY);
  private fadeStart = new Float64Array(INITIAL_CAPACITY);
  private fadeProgress = new Float64Array(INITIAL_CAPACITY);
  private restUntil = new Float64Array(INITIAL_CAPACITY);
  private fadeStartAlpha = new Float64Array(INITIAL_CAPACITY);
  private shapeLength = new Float64Array(INITIAL_CAPACITY);
  private lagSince = new Float64Array(INITIAL_CAPACITY).fill(Number.POSITIVE_INFINITY);
  private shapeVertexCount = new Int32Array(INITIAL_CAPACITY);
  private leg = new Int32Array(INITIAL_CAPACITY);
  private legOffset = new Int32Array(INITIAL_CAPACITY);
  private legCount = new Int32Array(INITIAL_CAPACITY);
  private legCapacity = new Int32Array(INITIAL_CAPACITY);
  private legPool = new Float64Array(INITIAL_CAPACITY * 16 * LEG_STRIDE);
  private legPoolUsed = 0;
  private shapeHint = new Int32Array(INITIAL_CAPACITY);
  private phase = new Uint8Array(INITIAL_CAPACITY);
  private reason = new Uint8Array(INITIAL_CAPACITY);
  private settleLeft = new Float64Array(INITIAL_CAPACITY);
  private settleSeconds = new Float64Array(INITIAL_CAPACITY);
  /** Web Mercator metres per ground metre where the glide began. */
  private settleScale = new Float64Array(INITIAL_CAPACITY).fill(1);
  private settleOffset = new Float64Array(INITIAL_CAPACITY * SETTLE_STRIDE);
  private readonly shapes: (Shape | undefined)[] = [];
  private readonly plans: (MotionPlan | undefined)[] = [];
  private readonly shapeRecords: (Float64Array | undefined)[] = [];
  private readonly shapeAttributes: (Float32Array | undefined)[] = [];
  private readonly shapeIntegrals: (Float64Array | undefined)[] = [];
  private readonly pendingPlans: (MotionPlan | undefined)[] = [];
  private readonly pendingShapes: (Shape | undefined)[] = [];
  private readonly freeSlots: number[] = [];
  private readonly scratchTarget = createTargetState();
  private readonly scratchSample = createShapeSample();
  private scale = 1;
  private window = 0;

  constructor(params: ControllerParams = DEFAULT_CONTROLLER) {
    this.params = params;
  }

  /**
   * Plan seconds per wall-clock second (1 live, 10 for a 10x replay). Fades and the resync gap are
   * wall-clock durations, so they are stretched by this factor on the plan clock; the motion itself
   * (speeds, accelerations, maxStep) stays on the plan clock.
   */
  get timeScale(): number {
    return this.scale;
  }

  set timeScale(value: number) {
    if (!(Number.isFinite(value) && value > 0)) {
      throw new RangeError(`time scale must be finite and above 0, got ${value}`);
    }
    this.scale = value;
  }

  /**
   * Metres of track the drawn height `z` is a mean over (`meanHeight`): the baked height has a kink
   * at every vertex and steps where the terrain model does, the mean has neither, so a train rises
   * and falls gently however fast it runs. 0 (the default) draws the baked height. Set it before
   * trains are added; a train that stands keeps the height it has until it runs on.
   */
  get heightWindow(): number {
    return this.window;
  }

  set heightWindow(metres: number) {
    if (!(Number.isFinite(metres) && metres >= 0)) {
      throw new RangeError(`height window must be finite and not negative, got ${metres}`);
    }
    this.window = metres;
  }

  /** Adds a trip at time `now`, placed on its target and fading in; returns its slot. */
  add(shape: Shape, plan: MotionPlan, now: number): number {
    const slot = this.freeSlots.pop() ?? this.count++;
    this.ensureCapacity(this.count);
    this.alive[slot] = 1;
    this.swaps[slot] = 0;
    this.leg[slot] = 0;
    this.clearSettle(slot);
    this.pendingPlans[slot] = undefined;
    this.pendingShapes[slot] = undefined;
    this.assignShape(slot, shape);
    this.assignPlan(slot, plan);
    if (stopsOutside(plan, shape.length)) this.outOfRangePlans++;
    this.moveToTarget(slot, now);
    this.reason[slot] = 0;
    return slot;
  }

  /** Frees a slot and drops its shape and plan references; advance skips it, add may reuse it. */
  remove(slot: number): void {
    if (!this.alive[slot]) return;
    this.alive[slot] = 0;
    this.legCapacity[slot] = 0;
    this.alpha[slot] = 0;
    this.shapes[slot] = undefined;
    this.plans[slot] = undefined;
    this.shapeRecords[slot] = undefined;
    this.shapeAttributes[slot] = undefined;
    this.shapeIntegrals[slot] = undefined;
    this.pendingPlans[slot] = undefined;
    this.pendingShapes[slot] = undefined;
    this.freeSlots.push(slot);
  }

  /** The shape of a live slot (RangeError for a free slot). */
  shapeOf(slot: number): Shape {
    this.requireLive(slot);
    return this.shapes[slot] as Shape;
  }

  /** The plan of a live slot (RangeError for a free slot). */
  planOf(slot: number): MotionPlan {
    this.requireLive(slot);
    return this.plans[slot] as MotionPlan;
  }

  lastCrossfade(slot: number): CrossfadeReason {
    return REASONS[this.reason[slot] as number] as CrossfadeReason;
  }

  /**
   * Replaces the plan (and optionally the shape) of a slot. The error is measured at the slot's
   * own time, so it compares positions at one instant; `now` starts the fade when one is needed.
   * RangeError for a free slot.
   */
  update(slot: number, plan: MotionPlan, now: number, shape?: Shape): UpdateResult {
    this.requireLive(slot);
    const nextShape = shape ?? (this.shapes[slot] as Shape);
    if (stopsOutside(plan, nextShape.length)) this.outOfRangePlans++;
    const probe = this.scratchTarget;
    probe.leg = this.leg[slot] as number;
    evaluateLegsAt(plan.legData, 0, plan.legs.length, this.time[slot] as number, probe);
    clampToShape(probe, this.shapeLength[slot] as number);
    const sameShape = nextShape === this.shapes[slot];
    const error = sameShape ? probe.s - (this.s[slot] as number) : Number.NaN;
    if (sameShape && !Number.isFinite(error)) {
      this.pendingPlans[slot] = plan;
      this.pendingShapes[slot] = undefined;
      this.resync(slot, now, INVALID_REASON);
      return { error, crossfade: "invalid" };
    }
    let crossfade: CrossfadeReason | undefined;
    if (!sameShape) crossfade = "shape";
    else if (this.movesOrigin(slot, plan, probe)) crossfade = "start";
    else if (Math.abs(error) > this.params.crossfadeDistance) crossfade = "distance";
    else if (this.stoppingPoint(slot) > probe.cap + this.params.passedStopTolerance) {
      crossfade = "stop";
    }
    if (crossfade) {
      this.beginFadeOut(slot, plan, nextShape, now, crossfade);
    } else if (this.phase[slot] === PHASE_OUT) {
      this.pendingPlans[slot] = plan;
    } else {
      this.assignPlan(slot, plan);
      this.leg[slot] = probe.leg;
      this.targetS[slot] = probe.s;
      this.targetV[slot] = probe.v;
      this.cap[slot] = probe.cap;
    }
    return { error, crossfade };
  }

  /**
   * Replaces the shape of a slot by another shape of the same track: the same arc lengths with
   * more or fewer vertices, for example the full shape for a simplified one. Nothing along the
   * track changes (arc length, speed, plan). Where the two shapes draw the train no further apart
   * than `maxGlide` ground metres, it is drawn where it was and glides to its place on the new
   * shape as it runs on, never backwards along the track; its height and heading follow within a
   * quarter of a second to four seconds of wall clock (`settling`, result `glide`). Further apart, the train fades
   * out, takes the new shape while hidden and fades in, as for any other change of shape
   * (`hidden`); so does a slot that is fading out already. A train that is not visible takes the
   * shape at once (`swapped`). RangeError for a free slot or a shape of another length, which is
   * another track and needs `update`.
   */
  refine(slot: number, shape: Shape, maxGlide = Number.POSITIVE_INFINITY): RefineResult {
    this.requireLive(slot);
    const old = this.shapes[slot] as Shape;
    const pending = this.pendingShapes[slot];
    const replaced = pending && pending !== old ? pending : old;
    if (shape === replaced) return "same";
    if (!(Math.abs(shape.length - replaced.length) <= SAME_TRACK_LENGTH)) {
      throw new RangeError(
        `refine needs the same track: length ${shape.length}, not ${replaced.length}`,
      );
    }
    if (pending) {
      this.pendingShapes[slot] = shape;
      return "hidden";
    }
    const s = this.s[slot] as number;
    const shown = this.phase[slot] !== PHASE_HIDDEN && (this.alpha[slot] as number) > 0;
    if (!(shown && Number.isFinite(s))) {
      this.assignShape(slot, shape);
      this.clearSettle(slot);
      if (Number.isFinite(s)) this.refreshSample(slot);
      return "swapped";
    }
    const sample = this.scratchSample;
    sampleShapeArrays(
      shape.records,
      shape.attributes,
      shape.vertexCount,
      shape.length,
      s,
      sample,
      0,
    );
    const distance = groundDistance(
      this.x[slot] as number,
      this.y[slot] as number,
      sample.x,
      sample.y,
    );
    const height = this.drawnHeight(shape, undefined, s, sample);
    if (distance > maxGlide) {
      this.beginFadeOut(
        slot,
        this.plans[slot] as MotionPlan,
        shape,
        this.time[slot] as number,
        "shape",
      );
      return "hidden";
    }
    return this.glideOnto(slot, shape, distance, height);
  }

  /** Takes the shape and keeps the drawn point where it is, as an offset from its place on the new shape that shrinks from here. */
  private glideOnto(slot: number, shape: Shape, distance: number, height: number): RefineResult {
    const sample = this.scratchSample;
    const o = slot * SETTLE_STRIDE;
    const offset = this.settleOffset;
    const east = (this.x[slot] as number) - sample.x;
    const north = (this.y[slot] as number) - sample.y;
    const up = (this.z[slot] as number) - height;
    offset[o + SETTLE_EAST] = east;
    offset[o + SETTLE_NORTH] = north;
    offset[o + SETTLE_UP] = up;
    offset[o + SETTLE_HEADING] = (this.tangentX[slot] as number) - sample.tangentX;
    offset[o + SETTLE_HEADING + 1] = (this.tangentY[slot] as number) - sample.tangentY;
    const far = Math.hypot(distance, up);
    this.assignShape(slot, shape);
    this.clearSettle(slot);
    if (far >= SETTLE_MIN_DISTANCE) {
      offset[o + SETTLE_REST] = distance >= SETTLE_MIN_DISTANCE ? 1 : 0;
      this.settleScale[slot] = distance > 0 ? Math.hypot(east, north) / distance : 1;
      this.settleSeconds[slot] = Math.min(
        Math.max(Math.sqrt((6 * far) / SETTLE_ACCELERATION), SETTLE_MIN_SECONDS),
        SETTLE_MAX_SECONDS,
      );
      this.settleLeft[slot] = 1;
    }
    this.refreshSample(slot);
    return far >= SETTLE_MIN_DISTANCE ? "glide" : "swapped";
  }

  /** Whether the slot is fading out to take another shape while hidden: until then it is drawn on the old one. */
  awaitsShape(slot: number): boolean {
    const pending = this.pendingShapes[slot];
    return this.alive[slot] === 1 && pending !== undefined && pending !== this.shapes[slot];
  }

  /**
   * Whether the slot is still in the first, timed part of a glide onto a shape it was given by
   * `refine`: its height and heading are still on their way. What may be left of the offset in
   * the plane after it (a slow or standing train) is under `glideDistance`.
   */
  settling(slot: number): boolean {
    return this.alive[slot] === 1 && (this.settleLeft[slot] as number) > 0;
  }

  /** How far in ground metres the slot is drawn from its place on its shape while a glide lasts, 0 otherwise. */
  glideDistance(slot: number): number {
    if (!this.alive[slot]) return 0;
    const o = slot * SETTLE_STRIDE;
    const offset = this.settleOffset;
    const rest = offset[o + SETTLE_REST] as number;
    if (!(rest > 0)) return 0;
    const start = Math.hypot(offset[o + SETTLE_EAST] as number, offset[o + SETTLE_NORTH] as number);
    return (rest * start) / (this.settleScale[slot] as number);
  }

  /**
   * Ends a glide that has become too wide to see (the view came closer): the train fades out,
   * drops the rest of its offset while hidden and fades in on its shape.
   */
  hideGlide(slot: number): void {
    if (!(this.glideDistance(slot) > 0) || this.phase[slot] === PHASE_OUT) return;
    this.beginFadeOut(
      slot,
      this.plans[slot] as MotionPlan,
      this.shapes[slot] as Shape,
      this.time[slot] as number,
      "shape",
    );
  }

  /**
   * Speed in m/s along the shape of the slot's plan at the slot's own time, the speed of the motion
   * the display follows (not the display's own speed, which differs only while it catches up with a
   * new plan). Zero at the origin before the first departure and in a dwell, undefined for a free
   * slot, a train that is hidden because its state is not finite, and a plan that has ended; a target beyond the
   * shape's ends is clamped to them and stands still, as the display does.
   */
  planSpeed(slot: number): number | undefined {
    if (!this.alive[slot] || this.phase[slot] === PHASE_HIDDEN) return undefined;
    const base = this.legOffset[slot] as number;
    const count = this.legCount[slot] as number;
    const t = this.time[slot] as number;
    if (!(count > 0) || Number.isNaN(t) || planEndedAt(this.legPool, base, count, t)) {
      return undefined;
    }
    const target = this.scratchTarget;
    target.leg = this.leg[slot] as number;
    this.evaluateSlot(slot, t, target);
    return Number.isFinite(target.v) ? target.v : undefined;
  }

  /** Advances every live slot to time `now` (seconds, the plans' clock). */
  advance(now: number): void {
    const alive = this.alive;
    for (let slot = 0; slot < this.count; slot++) {
      if (alive[slot]) this.advanceSlot(slot, now);
    }
  }

  /**
   * Ends every fade at once: a train fading in is fully visible, one fading out gets its pending plan
   * now, one gliding onto a refined shape is on it. For a clock that stands still, which no fade
   * (counted in the plans' time) could finish.
   */
  settleFades(now: number): void {
    for (let slot = 0; slot < this.count; slot++) {
      if (!this.alive[slot]) continue;
      if (this.phase[slot] === PHASE_OUT) this.resync(slot, now, this.reason[slot] as number);
      if (this.phase[slot] === PHASE_IN) {
        this.alpha[slot] = 1;
        this.phase[slot] = PHASE_NONE;
      }
      if (this.glideDistance(slot) > 0 && this.phase[slot] !== PHASE_HIDDEN) {
        this.clearSettle(slot);
        this.refreshSample(slot);
      }
    }
  }

  /** Advances one slot to time `now`; a free slot is left alone. */
  advanceSlot(slot: number, now: number): void {
    if (!this.alive[slot]) return;
    const from = this.s[slot] as number;
    const start = this.time[slot] as number;
    const elapsed = now - start;
    if (!(elapsed > 0)) return;
    if (this.phase[slot] === PHASE_HIDDEN) {
      this.moveToTarget(slot, now);
      return;
    }
    const gap = this.params.resyncGap * this.scale;
    if (now < (this.restUntil[slot] as number) && elapsed <= gap) {
      this.time[slot] = now;
      if (this.settle(slot, elapsed, 0)) this.refreshSample(slot);
      return;
    }
    if (elapsed > gap) {
      this.resync(slot, now, GAP_REASON);
      return;
    }
    const steps = Math.ceil(elapsed / this.params.maxStep);
    const h = elapsed / steps;
    for (let k = 1; k <= steps; k++) {
      if (this.step(slot, k === steps ? now : start + k * h, h)) {
        this.resync(slot, now, this.reason[slot] as number);
        return;
      }
    }
    if (!Number.isFinite(this.s[slot] as number)) {
      this.resync(slot, now, INVALID_REASON);
      return;
    }
    this.settle(slot, elapsed, (this.s[slot] as number) - from);
    this.refreshSample(slot);
  }

  /**
   * Moves the glide of a refined slot on by `elapsed` seconds of the plan clock and `run` metres
   * of track; false when it has none.
   */
  private settle(slot: number, elapsed: number, run: number): boolean {
    const before = this.settleLeft[slot] as number;
    const o = slot * SETTLE_STRIDE;
    const offset = this.settleOffset;
    const rest = offset[o + SETTLE_REST] as number;
    if (!(before > 0 || rest > 0)) return false;
    let left = 0;
    if (before > 0) {
      left = before - elapsed / ((this.settleSeconds[slot] as number) * this.scale);
      left = left > FADE_ROUNDING ? left : 0;
      this.settleLeft[slot] = left;
    }
    if (rest > 0) {
      const scale = this.settleScale[slot] as number;
      const start = Math.hypot(
        offset[o + SETTLE_EAST] as number,
        offset[o + SETTLE_NORTH] as number,
      );
      const given = run > 0 ? (SETTLE_RUN_SHARE * run * scale) / start : 0;
      const next = Math.min(rest, Math.max(rest - given, left * left * (3 - 2 * left)));
      offset[o + SETTLE_REST] = next * start > (SETTLE_MIN_DISTANCE / 10) * scale ? next : 0;
    }
    return true;
  }

  private clearSettle(slot: number): void {
    this.settleLeft[slot] = 0;
    this.settleOffset[slot * SETTLE_STRIDE + SETTLE_REST] = 0;
  }

  /**
   * Writes the head pose of slots [0, count) into `out` (HEAD_STRIDE floats per slot; free slots
   * get opacity 0); RangeError when `out` is shorter than count * HEAD_STRIDE.
   *
   * x, y are Web Mercator metres relative to (originX, originY), times `scale`. Relative values
   * keep centimetres in Float32 near the origin (absolute EPSG:3857 values near 7e6 m keep only
   * about 0.5 m). A Web Mercator metre is a metre on a sphere of radius 6378137 m stretched by
   * 1 / cos(latitude). A renderer that takes metre offsets on its own sphere of radius r (deck.gl
   * METER_OFFSETS) needs scale = cos(lat0) * r / 6378137 at the origin's latitude lat0, and that is
   * exact only near the origin: north or south of it the error grows as about d^2 tan(lat0) / (2 R),
   * at 50 degrees north 0.09 m at 1 km, 9 m at 10 km, 230 m at 50 km. Re-centre the origin near the
   * camera, or draw in a coordinate mode that is linear in Web Mercator (scale 1).
   */
  writeHeads(originX: number, originY: number, out: Float32Array, scale = 1): void {
    checkScale(scale);
    if (out.length < this.count * HEAD_STRIDE) {
      throw new RangeError(`out holds ${out.length} floats, ${this.count * HEAD_STRIDE} needed`);
    }
    for (let slot = 0; slot < this.count; slot++) {
      this.writeHead(slot, slot * HEAD_STRIDE, originX, originY, out, scale);
    }
  }

  /**
   * writeHeads for the first `slotCount` entries of `slots` (for example the trains in view plus a
   * margin), written in that order from the start of `out`. RangeError when slotCount exceeds
   * slots.length, a listed slot was never added, or `out` is shorter than slotCount * HEAD_STRIDE.
   */
  writeHeadSlots(
    slots: ArrayLike<number>,
    slotCount: number,
    originX: number,
    originY: number,
    out: Float32Array,
    scale = 1,
  ): void {
    checkScale(scale);
    if (!(slotCount >= 0 && slotCount <= slots.length)) {
      throw new RangeError(`slotCount ${slotCount} outside [0, ${slots.length}]`);
    }
    if (out.length < slotCount * HEAD_STRIDE) {
      throw new RangeError(`out holds ${out.length} floats, ${slotCount * HEAD_STRIDE} needed`);
    }
    for (let k = 0; k < slotCount; k++) {
      const slot = slots[k] as number;
      if (!(Number.isInteger(slot) && slot >= 0 && slot < this.count)) {
        throw new RangeError(`slot ${slot} was never added`);
      }
      this.writeHead(slot, k * HEAD_STRIDE, originX, originY, out, scale);
    }
  }

  private writeHead(
    slot: number,
    o: number,
    originX: number,
    originY: number,
    out: Float32Array,
    scale: number,
  ): void {
    out[o] = ((this.x[slot] as number) - originX) * scale;
    out[o + 1] = ((this.y[slot] as number) - originY) * scale;
    out[o + 2] = this.z[slot] as number;
    out[o + 3] = Math.atan2(this.tangentY[slot] as number, this.tangentX[slot] as number);
    out[o + 4] = this.alive[slot] ? (this.alpha[slot] as number) : 0;
  }

  private requireLive(slot: number): void {
    if (!this.alive[slot]) throw new RangeError(`slot ${slot} is not in use`);
  }

  private ensureCapacity(needed: number): void {
    if (needed <= this.s.length) return;
    const capacity = Math.max(needed, this.s.length * 2);
    this.time = grownFloat64(this.time, capacity);
    this.s = grownFloat64(this.s, capacity);
    this.v = grownFloat64(this.v, capacity);
    this.alpha = grownFloat64(this.alpha, capacity);
    this.targetS = grownFloat64(this.targetS, capacity);
    this.targetV = grownFloat64(this.targetV, capacity);
    this.cap = grownFloat64(this.cap, capacity);
    this.x = grownFloat64(this.x, capacity);
    this.y = grownFloat64(this.y, capacity);
    this.z = grownFloat64(this.z, capacity);
    this.tangentX = grownFloat64(this.tangentX, capacity);
    this.tangentY = grownFloat64(this.tangentY, capacity);
    this.beyondEnd = grownFloat64(this.beyondEnd, capacity);
    this.fadeStart = grownFloat64(this.fadeStart, capacity);
    this.fadeProgress = grownFloat64(this.fadeProgress, capacity);
    this.restUntil = grownFloat64(this.restUntil, capacity);
    this.fadeStartAlpha = grownFloat64(this.fadeStartAlpha, capacity);
    this.shapeLength = grownFloat64(this.shapeLength, capacity);
    this.speedCeiling = grownFloat64(this.speedCeiling, capacity);
    this.settleLeft = grownFloat64(this.settleLeft, capacity);
    this.settleSeconds = grownFloat64(this.settleSeconds, capacity);
    this.settleScale = grownFloat64(this.settleScale, capacity);
    this.settleOffset = grownFloat64(this.settleOffset, capacity * SETTLE_STRIDE);
    this.lagSince = grownFloat64(this.lagSince, capacity).fill(
      Number.POSITIVE_INFINITY,
      this.lagSince.length,
    );
    this.shapeVertexCount = grownInt32(this.shapeVertexCount, capacity);
    this.swaps = grownInt32(this.swaps, capacity);
    this.leg = grownInt32(this.leg, capacity);
    this.legOffset = grownInt32(this.legOffset, capacity);
    this.legCount = grownInt32(this.legCount, capacity);
    this.legCapacity = grownInt32(this.legCapacity, capacity);
    this.shapeHint = grownInt32(this.shapeHint, capacity);
    this.alive = grownUint8(this.alive, capacity);
    this.phase = grownUint8(this.phase, capacity);
    this.reason = grownUint8(this.reason, capacity);
  }

  private assignShape(slot: number, shape: Shape): void {
    this.shapes[slot] = shape;
    this.shapeRecords[slot] = shape.records;
    this.shapeAttributes[slot] = shape.attributes;
    this.shapeIntegrals[slot] = undefined;
    this.shapeLength[slot] = shape.length;
    this.shapeVertexCount[slot] = shape.vertexCount;
    this.shapeHint[slot] = 0;
  }

  private assignPlan(slot: number, plan: MotionPlan): void {
    this.plans[slot] = plan;
    this.restUntil[slot] = 0;
    const legs = plan.legs.length;
    if (legs > (this.legCapacity[slot] as number)) {
      const capacity = Math.max(legs, 2 * (this.legCapacity[slot] as number));
      this.legOffset[slot] = this.reservePool(capacity * LEG_STRIDE);
      this.legCapacity[slot] = capacity;
    }
    this.legPool.set(plan.legData, this.legOffset[slot] as number);
    this.legCount[slot] = legs;
  }

  private reservePool(size: number): number {
    if (this.legPoolUsed + size > this.legPool.length) this.compactPool(size);
    const offset = this.legPoolUsed;
    this.legPoolUsed += size;
    return offset;
  }

  private compactPool(extra: number): void {
    let live = extra;
    for (let slot = 0; slot < this.count; slot++) {
      if (this.alive[slot]) live += (this.legCapacity[slot] as number) * LEG_STRIDE;
    }
    const pool = new Float64Array(Math.max(2 * live, this.legPool.length));
    let used = 0;
    for (let slot = 0; slot < this.count; slot++) {
      const size = (this.legCapacity[slot] as number) * LEG_STRIDE;
      if (!this.alive[slot] || size === 0) continue;
      const from = this.legOffset[slot] as number;
      pool.set(this.legPool.subarray(from, from + size), used);
      this.legOffset[slot] = used;
      used += size;
    }
    this.legPool = pool;
    this.legPoolUsed = used;
  }

  private moveToTarget(slot: number, now: number): void {
    const target = this.scratchTarget;
    target.leg = this.leg[slot] as number;
    this.evaluateSlot(slot, now, target);
    this.time[slot] = now;
    this.restUntil[slot] = 0;
    this.lagSince[slot] = Number.POSITIVE_INFINITY;
    this.alpha[slot] = 0;
    this.clearSettle(slot);
    if (!(Number.isFinite(target.s) && Number.isFinite(target.v) && Number.isFinite(target.cap))) {
      this.leg[slot] = 0;
      this.s[slot] = Number.NaN;
      this.v[slot] = 0;
      this.phase[slot] = PHASE_HIDDEN;
      return;
    }
    this.leg[slot] = target.leg;
    this.s[slot] = target.s;
    this.v[slot] = target.v;
    this.targetS[slot] = target.s;
    this.targetV[slot] = target.v;
    this.cap[slot] = target.cap;
    this.phase[slot] = PHASE_IN;
    this.fadeStart[slot] = now;
    this.fadeProgress[slot] = 0;
    this.refreshSample(slot);
  }

  private beginFadeOut(
    slot: number,
    plan: MotionPlan,
    shape: Shape,
    now: number,
    reason: CrossfadeReason,
  ): void {
    this.pendingPlans[slot] = plan;
    this.pendingShapes[slot] = shape;
    this.reason[slot] = REASONS.indexOf(reason);
    this.restUntil[slot] = 0;
    if (this.phase[slot] !== PHASE_OUT) {
      this.phase[slot] = PHASE_OUT;
      this.fadeStart[slot] = now;
      this.fadeProgress[slot] = 0;
      this.fadeStartAlpha[slot] = this.alpha[slot] as number;
    }
  }

  private resync(slot: number, now: number, reasonCode: number): void {
    const plan = this.pendingPlans[slot];
    const shape = this.pendingShapes[slot];
    if (plan) this.assignPlan(slot, plan);
    if (shape) this.assignShape(slot, shape);
    this.pendingPlans[slot] = undefined;
    this.pendingShapes[slot] = undefined;
    this.reason[slot] = reasonCode;
    this.swaps[slot] = (this.swaps[slot] as number) + 1;
    this.moveToTarget(slot, now);
  }

  /** One integration step to time t; returns true when a fade-out has completed (swap due). */
  private step(slot: number, t: number, h: number): boolean {
    const p = this.params;
    const phase = this.phase[slot];
    if (phase === PHASE_OUT) {
      const progress = this.advanceFade(slot, t, h, p.fadeOutDuration);
      const startAlpha = this.fadeStartAlpha[slot] as number;
      if (progress >= 1 || startAlpha <= 0) return true;
      this.alpha[slot] = startAlpha * (1 - progress);
    } else if (phase === PHASE_IN) {
      const progress = this.advanceFade(slot, t, h, p.fadeInDuration);
      this.alpha[slot] = Math.min(1, progress);
      if (progress >= 1) this.phase[slot] = PHASE_NONE;
    }
    this.control(slot, t, h);
    this.time[slot] = t;
    const lag = (this.targetS[slot] as number) - (this.s[slot] as number);
    const reason = this.phase[slot] === PHASE_OUT ? undefined : this.outOfReach(slot, t, lag);
    if (reason) {
      this.beginFadeOut(
        slot,
        this.plans[slot] as MotionPlan,
        this.shapes[slot] as Shape,
        t,
        reason,
      );
    }
    return false;
  }

  /**
   * Why a display that is not fading out must be crossfaded to its target after a step: further than
   * crossfadeDistance from it, or more than chaseDistance behind it for so long that the fade-out
   * has to start now to end at lagTimeout.
   */
  private outOfReach(slot: number, t: number, lag: number): CrossfadeReason | undefined {
    const p = this.params;
    if (!(lag > p.chaseDistance)) this.lagSince[slot] = Number.POSITIVE_INFINITY;
    else if (!(t >= (this.lagSince[slot] as number))) this.lagSince[slot] = t;
    if (Math.abs(lag) > p.crossfadeDistance) return "distance";
    const behindFor = t - (this.lagSince[slot] as number);
    return behindFor >= p.lagTimeout - p.fadeOutDuration * this.scale ? "lag" : undefined;
  }

  /**
   * Adds the part of the step (t - h, t] after the fade started, in wall-clock time, to the fade
   * progress; accumulating keeps the fade continuous when the time scale changes during it.
   */
  private advanceFade(slot: number, t: number, h: number, duration: number): number {
    const span = Math.min(h, t - (this.fadeStart[slot] as number));
    const sum =
      (this.fadeProgress[slot] as number) + (span > 0 ? span / (duration * this.scale) : 0);
    const progress = sum > 1 - FADE_ROUNDING ? 1 : sum;
    this.fadeProgress[slot] = progress;
    return progress;
  }

  private control(slot: number, t: number, h: number): void {
    const p = this.params;
    const s = this.s[slot] as number;
    const v = this.v[slot] as number;
    const previousTargetS = this.targetS[slot] as number;
    const error = previousTargetS - s;
    const target = this.scratchTarget;
    target.leg = this.leg[slot] as number;
    this.evaluateSlot(slot, t, target);
    this.leg[slot] = target.leg;
    this.targetS[slot] = target.s;
    this.targetV[slot] = target.v;
    this.cap[slot] = target.cap;
    const meanTargetSpeed = (target.s - previousTargetS) / h;
    const magnitude = Math.abs(error);
    const linear = magnitude / p.gainTime;
    const catchUp =
      p.catchUpDeceleration < Number.POSITIVE_INFINITY
        ? Math.min(linear, Math.sqrt(2 * p.catchUpDeceleration * magnitude))
        : linear;
    const ceiling = this.ceilingAt(slot, target, s, error);
    this.speedCeiling[slot] = ceiling;
    const floor = error < 0 ? p.aheadSpeedFraction * target.v : 0;
    const command = Math.min(
      Math.max(meanTargetSpeed + (error >= 0 ? catchUp : -catchUp), floor),
      ceiling,
    );
    const room = target.cap - s;
    const braked = room > 0 ? Math.min(command, Math.sqrt(2 * p.brakingDeceleration * room)) : 0;
    const maxChange = p.accelerationLimit * h;
    const nextV = v + Math.min(Math.max(braked - v, -maxChange), maxChange);
    const next = s + nextV * h;
    const canStop = nextV * nextV <= 2 * p.accelerationLimit * room;
    const nextS = room >= 0 && canStop && next > target.cap ? target.cap : next;
    this.v[slot] = nextV;
    this.s[slot] = nextS;
    if (nextV === 0 && target.v === 0 && nextS === target.s && this.phase[slot] === PHASE_NONE) {
      this.restUntil[slot] = this.nextDeparture(slot, target.leg, t);
    }
  }

  /**
   * The fastest the display at s may be drawn: the top speed of the leg it is in (the target's leg or,
   * for a display still before that leg's first stop, an earlier one) times topSpeedFactor, or times
   * chaseSpeedFactor while it is more than chaseDistance behind. In the target's own leg never below
   * the target's speed, so a plan that runs faster than its top speed is still followed.
   */
  private ceilingAt(slot: number, target: TargetState, s: number, error: number): number {
    const p = this.params;
    const base = this.legOffset[slot] as number;
    let leg = target.leg;
    while (leg > 0 && s < (this.legPool[base + leg * LEG_STRIDE + LEG_S0] as number)) leg--;
    const top = this.legPool[base + leg * LEG_STRIDE + LEG_TOP_SPEED] as number;
    const bound = (error > p.chaseDistance ? p.chaseSpeedFactor : p.topSpeedFactor) * top;
    return leg === target.leg ? Math.max(bound, target.v) : bound;
  }

  /**
   * Whether an update moves the first stop of a train that has not left it: the display rests at
   * the origin its plan waits at before the first departure, and the new plan waits before its own
   * first departure more than originMoveTolerance away. A train that has not started is not running,
   * so it appears where it now starts instead of being driven there.
   */
  private movesOrigin(slot: number, plan: MotionPlan, probe: TargetState): boolean {
    const t = this.time[slot] as number;
    const tolerance = this.params.originMoveTolerance;
    const s = this.s[slot] as number;
    return (
      this.leg[slot] === 0 &&
      this.v[slot] === 0 &&
      t < (this.legPool[this.legOffset[slot] as number] as number) &&
      t < (plan.legData[0] as number) &&
      Math.abs(s - (this.targetS[slot] as number)) <= tolerance &&
      Math.abs(probe.s - s) > tolerance
    );
  }

  /** Where the display comes to rest when it brakes at the acceleration limit from now on. */
  private stoppingPoint(slot: number): number {
    const v = this.v[slot] as number;
    return (this.s[slot] as number) + (v * v) / (2 * this.params.accelerationLimit);
  }

  /**
   * Time until which a display resting on its resting target stays exactly where it is: the next
   * departure after t, or Infinity after the last arrival. Until then a frame changes only time.
   */
  private nextDeparture(slot: number, leg: number, t: number): number {
    const base = this.legOffset[slot] as number;
    const count = this.legCount[slot] as number;
    const departure = this.legPool[base + leg * LEG_STRIDE] as number;
    if (t <= departure) return departure;
    return leg + 1 < count
      ? (this.legPool[base + (leg + 1) * LEG_STRIDE] as number)
      : Number.POSITIVE_INFINITY;
  }

  private evaluateSlot(slot: number, t: number, out: TargetState): void {
    evaluateLegsAt(
      this.legPool,
      this.legOffset[slot] as number,
      this.legCount[slot] as number,
      t,
      out,
    );
    clampToShape(out, this.shapeLength[slot] as number);
  }

  /** The height a train at arc length s of a shape is drawn at; `sample` is the shape's sample there. */
  private drawnHeight(
    shape: Shape,
    integral: Float64Array | undefined,
    s: number,
    sample: ShapeSample,
  ): number {
    if (!(this.window > 0)) return sample.z;
    return meanHeightArrays(
      shape.records,
      shape.attributes,
      integral ?? heightIntegral(shape),
      shape.vertexCount,
      shape.length,
      s,
      this.window,
      sample.segment,
    );
  }

  private heightOf(slot: number, sample: ShapeSample): number {
    if (!(this.window > 0)) return sample.z;
    const shape = this.shapes[slot] as Shape;
    let integral = this.shapeIntegrals[slot];
    if (!integral) {
      integral = heightIntegral(shape);
      this.shapeIntegrals[slot] = integral;
    }
    return this.drawnHeight(shape, integral, this.s[slot] as number, sample);
  }

  private refreshSample(slot: number): void {
    const sample = this.scratchSample;
    this.shapeHint[slot] = sampleShapeArrays(
      this.shapeRecords[slot] as Float64Array,
      this.shapeAttributes[slot] as Float32Array,
      this.shapeVertexCount[slot] as number,
      this.shapeLength[slot] as number,
      this.s[slot] as number,
      sample,
      this.shapeHint[slot] as number,
    );
    this.beyondEnd[slot] = sample.beyondEnd;
    const height = this.heightOf(slot, sample);
    const o = slot * SETTLE_STRIDE;
    const offset = this.settleOffset;
    const left = this.settleLeft[slot] as number;
    const rest = offset[o + SETTLE_REST] as number;
    if (!(left > 0 || rest > 0)) {
      this.x[slot] = sample.x;
      this.y[slot] = sample.y;
      this.z[slot] = height;
      this.tangentX[slot] = sample.tangentX;
      this.tangentY[slot] = sample.tangentY;
      return;
    }
    const weight = left > 0 ? left * left * (3 - 2 * left) : 0;
    this.x[slot] = sample.x + rest * (offset[o + SETTLE_EAST] as number);
    this.y[slot] = sample.y + rest * (offset[o + SETTLE_NORTH] as number);
    this.z[slot] = height + weight * (offset[o + SETTLE_UP] as number);
    const tangentX = sample.tangentX + weight * (offset[o + SETTLE_HEADING] as number);
    const tangentY = sample.tangentY + weight * (offset[o + SETTLE_HEADING + 1] as number);
    const norm = Math.hypot(tangentX, tangentY);
    this.tangentX[slot] = norm > 1e-9 ? tangentX / norm : sample.tangentX;
    this.tangentY[slot] = norm > 1e-9 ? tangentY / norm : sample.tangentY;
  }
}
