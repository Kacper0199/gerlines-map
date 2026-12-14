import { AUTO_FOLLOW_OFF_ZOOM } from "./auto-follow.ts";
import {
  AROUND_HOLD_MS,
  AROUND_PITCH,
  AROUND_PITCH_SWING,
  AROUND_ZOOM_SWING,
  FOLLOW_MAX_ZOOM,
  FOLLOW_MIN_PITCH,
  FOLLOW_MIN_ZOOM,
  FOLLOW_ORBIT_DEG,
  FOLLOW_PITCH,
  FOLLOW_ZOOM,
  SELECT_MIN_ZOOM,
} from "./camera-constants.ts";
import {
  type ChasePose,
  ChaseRig,
  type ChaseTarget,
  type HandOffset,
  shortestTurn,
} from "./chase-rig.ts";
import { AroundCircle } from "./follow-around.ts";
import { anchorBackM, fitZoom, pivotBackM, safeRadiusM } from "./follow-framing.ts";
import {
  cameraAbove,
  cameraFoot,
  higherGround,
  LookHeight,
  regrounded,
  StandBack,
  standBackZoom,
  wantedHeight,
} from "./look-height.ts";
import { routeBounds, splitRoute } from "./route-split.ts";
import type { ViewPadding } from "./view-padding.ts";

const ROUTE_MAX_ZOOM = 14;
/** Room around the route inside the card padding: the top edge, and the live bar and the credits at the bottom. */
const ROUTE_MARGIN = { top: 56, bottom: 104, left: 32, right: 32 };
const NO_MARGIN = { top: 0, bottom: 0, left: 0, right: 0 };
/** The margin takes at most this share of the free map along an axis, both sides together. */
const ROUTE_MARGIN_SHARE = 1 / 3;

/**
 * The room kept around a fitted route inside the free map: the whole margin where there is room for it, less where
 * a raised sheet leaves little, so the margin never asks for more than the map has (a phone at its half sheet has
 * about 130 px of free height, the whole margin 160).
 */
export function routeMargin(
  padding: ViewPadding,
  viewport: { readonly width: number; readonly height: number } | undefined,
): ViewPadding {
  if (!viewport) return ROUTE_MARGIN;
  const share = (free: number, sides: number) =>
    Math.min(1, (Math.max(0, free) * ROUTE_MARGIN_SHARE) / sides);
  const tall = share(
    viewport.height - padding.top - padding.bottom,
    ROUTE_MARGIN.top + ROUTE_MARGIN.bottom,
  );
  const wide = share(
    viewport.width - padding.left - padding.right,
    ROUTE_MARGIN.left + ROUTE_MARGIN.right,
  );
  return {
    top: Math.round(ROUTE_MARGIN.top * tall),
    bottom: Math.round(ROUTE_MARGIN.bottom * tall),
    left: Math.round(ROUTE_MARGIN.left * wide),
    right: Math.round(ROUTE_MARGIN.right * wide),
  };
}
const FIT_MS = 900;
const NORTH_MS = 600;
/** The way back from a close Follow takes longer the closer it stood, up to this. */
const REST_MS_PER_ZOOM = 250;
const REST_MS_FROM_ZOOM = 17.5;
const REST_MAX_MS = 1200;
/** A heading that changes by this much between two frames on time is a train that turned round. */
const TURNED_ROUND_DEG = 120;
const TURN_ROUND_ON_TIME_S = 0.25;
const TURN_ROUND_MAX_M = 600;
const METRES_PER_DEGREE = 111_195;
/** A frame that comes later than this after the last one moves the camera as if it came on time. */
const MAX_STEP_S = 0.1;
const ORBIT_STEP_DEG = 15;
const TILT_STEP_DEG = 5;
const ZOOM_STEP = 0.5;
const NO_HAND = { turn: 0, tilt: 0 };
/** A turn gesture that ends at speed glides on for this long at that speed, at most this far. */
const TURN_GLIDE_S = 0.3;
const TURN_GLIDE_MAX_DEG = 45;
/** A turn by hand never runs further ahead of the camera than this, so a fling does not spin the map for seconds. */
const TURN_LEAD_MAX_DEG = 150;
/** A Follow that started quietly closes on the train this slowly (1/s) until it is this near. */
const QUIET_CENTRE_RATE = 1.5;
const QUIET_CLOSE_M = 1;
/** The camera counts as turned from this bearing. */
const TURNED_DEG = 0.5;
/** A zoom that differs by this much from the one the rig set was set by the visitor (a pinch). */
const ZOOM_TOUCHED = 0.01;
/** The height of the map assumed where nobody measured it, pixels: only the camera's height over its centre is sized by it. */
const VIEW_HEIGHT_PX = 800;

export interface FollowSelected {
  readonly lon: number;
  readonly lat: number;
  readonly vertex: number;
  readonly legKey: string;
  /** The heading along the track in degrees from north; Follow looks along it. */
  readonly bearing?: number;
  /**
   * The point on the track a number of metres behind the head. Follow centres such a point, so the train and not
   * only its nose is framed; without it Follow centres the head.
   */
  readonly behind?: (metres: number) => { readonly lon: number; readonly lat: number };
  /** The length of the train as drawn, metres (0 or absent while it has no cars). */
  readonly lengthM?: number;
  /** The height the train is drawn at on the relief, metres (0 or absent on a flat map). */
  readonly z?: number;
}

export interface FollowRoute {
  readonly legKey: string;
  readonly path: Float32Array;
}

/** How Follow shows the train: from behind along the track, circling it, or on a map that stays north up. */
export type FollowView = "behind" | "around" | "north";

export interface FollowStart {
  readonly view?: FollowView;
  /** No dive: the camera keeps the zoom and the pitch it has and only closes on the train. */
  readonly quiet?: boolean;
  /** Follow starts by itself: it ends again when the reader zooms out of it. */
  readonly auto?: boolean;
}

interface CameraTarget {
  readonly center?: unknown;
  readonly zoom?: number;
}

/** The part of the MapLibre map the camera logic of the selected train uses. */
export interface FollowMap {
  jumpTo(options: Record<string, unknown>): unknown;
  easeTo(options: Record<string, unknown>): unknown;
  setPadding(padding: ViewPadding): unknown;
  cameraForBounds(
    bounds: [[number, number], [number, number]],
    options: { padding: ViewPadding; maxZoom: number },
  ): CameraTarget | undefined | null;
  isMoving(): boolean;
  /** The camera as it stands: centre, zoom, bearing, pitch and padding. */
  pose(): ChasePose;
  /**
   * The height of the relief as drawn under a point, metres: undefined on a flat map, null where the relief is on
   * and not known yet. Without it Follow leaves the height the camera looks at to the map.
   */
  ground?(lng: number, lat: number): number | null | undefined;
  /**
   * Hands the height the camera looks at to Follow (true: `jumpTo` then carries an `elevation` the map keeps) or
   * back to the map, which keeps its centre on the relief.
   */
  holdHeight?(held: boolean): void;
}

export interface FollowDeps {
  readonly map: FollowMap;
  readonly padding: () => ViewPadding;
  /** The padding Follow keeps the train at: `headingUp` looks along the track, otherwise the map is north up. */
  readonly followPadding?: (headingUp: boolean) => ViewPadding;
  /**
   * The pitch Follow settles at (undefined keeps the map's own). `always` asks for it whatever the reader's tilt
   * switch says: a camera that circles the train is a tilted view by choice.
   */
  readonly followPitch?: (always?: boolean) => number | undefined;
  /** The pitch Route fits the route at (undefined keeps the map's own). */
  readonly routePitch?: () => number | undefined;
  readonly reducedMotion?: () => boolean;
  /** The closest zoom the map goes to on its own. */
  readonly maxZoom?: number;
  /**
   * Lifts the map's zoom limit so Follow can come closer than `maxZoom`, and drops it again. It is lifted again when
   * a drag has ended Follow and the map rests: the limit then is the one of the map as it stands.
   */
  readonly liftZoomLimit?: (lifted: boolean) => void;
  /** The closest zoom Follow goes to now, for the base map shown and the way the train is drawn. */
  readonly ceiling?: () => number;
  /** The size of the map on screen; with it Follow keeps the head of the train inside the free map area. */
  readonly viewport?: () => { readonly width: number; readonly height: number };
  readonly flightMs: (ms: number) => number;
  readonly endGesture: () => void;
  readonly onFollowEnd: () => void;
  /** A key on the map asked to start or end Follow. */
  readonly requestFollow?: (on: boolean, start?: FollowStart) => void;
  /**
   * The view changed while Follow is on. `byHand` is false where Follow changed it itself (reduced motion came on
   * while the camera circled).
   */
  readonly onView?: (view: FollowView, byHand: boolean) => void;
  /** Whether a line or a journey has the camera: it places the map itself, so Follow does not turn it back north. */
  readonly guestCamera?: () => boolean;
  readonly now: () => number;
}

const TURN_KEYS: Readonly<Record<string, number>> = {
  ArrowLeft: -ORBIT_STEP_DEG,
  ArrowRight: ORBIT_STEP_DEG,
};
const TILT_KEYS: Readonly<Record<string, number>> = {
  ArrowUp: TILT_STEP_DEG,
  ArrowDown: -TILT_STEP_DEG,
};
const ZOOM_KEYS: Readonly<Record<string, number>> = {
  ArrowUp: ZOOM_STEP,
  "+": ZOOM_STEP,
  "=": ZOOM_STEP,
  ArrowDown: -ZOOM_STEP,
  "-": -ZOOM_STEP,
};
const PAN_KEYS = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]);

/** A train up to this long is framed at the zoom Follow starts at. */
const FULL_ZOOM_LENGTH_M = 200;
/** The most Follow stands back for a long train, in zoom levels: a 360 m ICE keeps cars about 8 px wide. */
const STAND_BACK_MAX = 0.6;

/** Whether a train has a place on the map in this frame; one whose state the kernel could not evaluate has none. */
function hasPlace(selected: FollowSelected): boolean {
  return Number.isFinite(selected.lon) && Number.isFinite(selected.lat);
}

function isFinitePose(pose: ChasePose): boolean {
  const { padding } = pose;
  return Number.isFinite(
    pose.lng +
      pose.lat +
      pose.zoom +
      pose.bearing +
      pose.pitch +
      padding.top +
      padding.bottom +
      padding.left +
      padding.right,
  );
}

/** How far Follow stands back so a long train stays in the frame: nothing up to 200 m, then with its length. */
export function standBack(lengthM: number, still: boolean): number {
  if (still || lengthM <= FULL_ZOOM_LENGTH_M) return 0;
  return Math.min(STAND_BACK_MAX, Math.log2(lengthM / FULL_ZOOM_LENGTH_M));
}

/**
 * The camera of the selected train: Follow chases it and Route fits the route ahead. While Follow is on, the rig is
 * the only thing that moves the camera: it looks along the track from behind the train, close enough for the 3D cars,
 * and every change (engaging, a turn of the track, a zoom step, the panel growing) is a spring and never a step. The
 * wheel, the zoom keys and the zoom buttons change the distance, the left and right keys turn the view around the
 * train. Follow has three views: behind the train, around it (a slow circle that lingers over the nose) and north
 * up. A drag ends Follow: the map turns back north and keeps its zoom, since the reader wants to look around there.
 * Switching Follow off leaves the train, so the map also stands back to its own closest zoom. Under reduced motion
 * the camera stays north up and is put on the train without a move of its own.
 */
export class FollowController {
  private readonly deps: FollowDeps;
  private readonly rig = new ChaseRig();
  private readonly look = new LookHeight();
  private readonly standBack = new StandBack();
  private following = false;
  private routeRequested = false;
  private settling: "no" | "north" | "rest" = "no";
  private lifted = false;
  private pose: ChasePose | null = null;
  private last: { readonly heading: number; readonly lon: number; readonly lat: number } | null =
    null;
  private back = 0;
  private view: FollowView = "behind";
  private quiet = false;
  private auto = false;
  private suppressed = false;
  private closing = false;
  private startPitch: number | null = null;
  private turn = 0;
  private handTurn = 0;
  private tilt = 0;
  private pendingTurn = 0;
  /** What a hand had added when the rig last set the camera: a camera taken up again stands there with it. */
  private posed: HandOffset = NO_HAND;
  private handAt = Number.NEGATIVE_INFINITY;
  private readonly circle = new AroundCircle();
  private aroundFit = FOLLOW_ZOOM;
  private zoomNudge = 0;
  private circling = false;
  private anchored: FollowView | null = null;
  private flatPitch: number | null = null;
  private zoom: number | null = null;
  private lastZoom: number | null = null;
  private lastAt = 0;
  private readonly pointers = new Set<number>();

  constructor(deps: FollowDeps) {
    this.deps = deps;
  }

  get isFollowing(): boolean {
    return this.following;
  }

  /** Whether Follow looks along the track (false: north up). */
  get looksAlongTrack(): boolean {
    return this.view === "behind";
  }

  /** The view Follow shows the train in. */
  get followView(): FollowView {
    return this.view;
  }

  /**
   * Where Follow is heading, known the moment it is asked for: the view, and the zoom its springs ease to (null
   * until the first frame of a Follow). A check that waits for the camera itself waits as long as the frames take.
   */
  get aim(): { readonly view: FollowView; readonly zoom: number | null } {
    const zoom = this.view === "around" ? this.aroundFit + this.zoomNudge : this.zoom;
    return { view: this.view, zoom: this.following ? zoom : null };
  }

  /**
   * Whether the reader ended Follow of this train themselves (a drag, a pan key, the button, F): the map is theirs,
   * and it does not start to travel by itself again until another train is selected.
   */
  get autoSuppressed(): boolean {
    return this.suppressed;
  }

  /** Whether a pointer is down on the map. */
  get pointerHeld(): boolean {
    return this.pointers.size > 0;
  }

  /** The selection changed: nothing asked for the old train applies. */
  reset(): void {
    if (this.following || this.lifted) this.settling = "rest";
    this.following = false;
    this.routeRequested = false;
    this.suppressed = false;
    this.release();
  }

  /**
   * A line or a journey took the camera and its flight has started: Follow ends, the map is not turned back north
   * (the new view placed it), a Route asked for no longer fits, and the lifted zoom limit goes.
   */
  handOver(): void {
    this.end("rest", false);
    this.routeRequested = false;
    if (this.settling === "no" && !this.lifted) return;
    this.settling = "no";
    this.dropZoomLimit();
  }

  /**
   * Starts or ends Follow. It starts behind the train with a dive to it, unless `start` names another view or asks
   * for a quiet start: the camera then keeps its zoom and pitch and only closes on the train. Ending it from outside
   * (the button, F) is the reader's own doing.
   */
  setFollowing(on: boolean, _selected: FollowSelected | null, start: FollowStart = {}): void {
    if (on === this.following) return;
    this.following = on;
    this.release();
    if (on) {
      this.routeRequested = false;
      this.settling = "no";
      this.view = start.view ?? "behind";
      this.quiet = start.quiet ?? false;
      this.auto = start.auto ?? false;
      this.closing = this.quiet;
      this.startPitch = null;
      this.flatPitch = null;
      this.anchored = null;
      this.zoomNudge = 0;
      this.circling = false;
      this.turn = 0;
      this.handTurn = 0;
      this.pendingTurn = 0;
      this.posed = NO_HAND;
      this.tilt = 0;
      this.handAt = Number.NEGATIVE_INFINITY;
    } else {
      this.settling = "rest";
      this.suppressed = true;
    }
  }

  /** Fits the route ahead now, or as soon as the route of the selected train is known. */
  showRoute(selected: FollowSelected | null, route: FollowRoute | undefined): void {
    this.routeRequested = true;
    this.fitRoute(selected, route);
  }

  pointerDown(id: number): void {
    this.pointers.add(id);
  }

  pointerUp(id: number): void {
    this.pointers.delete(id);
  }

  /** The pointers that are down steer Follow (two fingers on the train): the rig goes on under them. */
  releasePointers(): void {
    this.pointers.clear();
  }

  dragStart(): void {
    this.end("north", true);
  }

  /** A movement of the map began; `origin` is the event behind it (a key, a pointer, none). */
  moveStart(origin: { readonly key?: string } | undefined): void {
    if (origin?.key !== undefined && PAN_KEYS.has(origin.key)) this.end("north", true);
  }

  /** Comes closer (positive) or stands back; false when Follow is off and the map zooms as usual. */
  zoomBy(delta: number): boolean {
    if (!this.following) return false;
    const from = this.zoom ?? this.deps.map.pose().zoom;
    if (this.view === "around") {
      const nudged = this.aroundFit + this.zoomNudge + delta;
      this.zoomNudge = Math.min(this.ceiling(), Math.max(FOLLOW_MIN_ZOOM, nudged)) - this.aroundFit;
      return true;
    }
    this.zoom = this.clampZoom(from + delta);
    return true;
  }

  /**
   * Turns the view around the train. A turn that goes with a pointer (`fast`) is followed closely for as long as
   * the gesture lasts; a step by a key eases in. A camera that circles goes on in the direction of the turn.
   */
  turnBy(degrees: number, fast = false): boolean {
    if (!this.following) return false;
    if (!fast) {
      if (this.view === "around") this.circle.turn(degrees);
      else this.turn += degrees;
      return true;
    }
    const lead = this.rig.turnLead + this.pendingTurn;
    const within = Math.max(-TURN_LEAD_MAX_DEG - lead, Math.min(TURN_LEAD_MAX_DEG - lead, degrees));
    const kept = Math.sign(within) === Math.sign(degrees) ? within : 0;
    this.handTurn += kept;
    this.pendingTurn += kept;
    this.circle.steer(degrees);
    this.handAt = this.deps.now();
    return true;
  }

  /** Tilts the view by hand, within the pitch Follow allows; nothing where Follow leaves the pitch alone. */
  tiltBy(degrees: number): boolean {
    if (!this.following) return false;
    const base = this.basePitch();
    if (base === undefined) return true;
    const swing = this.view === "around" ? AROUND_PITCH_SWING : 0;
    const low = Math.min(FOLLOW_MIN_PITCH + swing, base);
    const high = FOLLOW_PITCH - swing;
    this.tilt = Math.max(low - base, Math.min(high - base, this.tilt + degrees));
    this.handAt = this.deps.now();
    return true;
  }

  /** A turn gesture ended at this speed: the view glides on a little and comes to rest. */
  turnRelease(degreesPerSecond: number): boolean {
    if (!this.following) return false;
    const glide = degreesPerSecond * TURN_GLIDE_S;
    return this.turnBy(Math.max(-TURN_GLIDE_MAX_DEG, Math.min(TURN_GLIDE_MAX_DEG, glide)), true);
  }

  /**
   * Changes the view; a turn or a tilt by hand does not carry over, the springs take the camera there. Around is
   * not to be had under reduced motion. `chosen` says the reader picked the view by its name, so the page keeps it
   * for the next Follow; north up by N or the compass and the way back behind by C are for now.
   */
  setView(view: FollowView, chosen = true): boolean {
    if (!this.following) return false;
    if (view === this.view) return true;
    if (view === "around" && this.deps.reducedMotion?.()) return false;
    const stands = this.pose ?? this.deps.map.pose();
    if (this.view === "around" && view === "north") this.zoom = this.clampZoom(stands.zoom);
    this.view = view;
    this.circling = false;
    this.quiet = false;
    this.auto = false;
    this.closing = false;
    this.dropHand();
    if (view === "around") this.enterAround(stands);
    this.deps.onView?.(view, chosen);
    return true;
  }

  /**
   * The circle starts where the camera looks, at the zoom that fits the train, level. Once per stay in the view: a
   * camera taken up again after a pointer was down goes on with the circle and the distance it had.
   */
  private enterAround(stands: ChasePose): void {
    this.circling = true;
    this.circle.begin(stands.bearing);
    this.zoomNudge = 0;
    this.handAt = Number.NEGATIVE_INFINITY;
    if (this.flatPitch === null && this.deps.followPitch?.() === undefined) {
      this.flatPitch = stands.pitch;
    }
  }

  /** What a hand turned and tilted is forgotten; the camera stays put and the view's own springs take it on. */
  private dropHand(): void {
    this.rig.settleHand();
    this.posed = NO_HAND;
    this.turn = 0;
    this.handTurn = 0;
    this.pendingTurn = 0;
    this.tilt = 0;
  }

  /** The compass while following: between looking along the track and north up. */
  toggleNorth(): boolean {
    return this.setView(this.view === "north" ? "behind" : "north", false);
  }

  /** Back behind the train at the distance Follow starts at. */
  resetView(): boolean {
    if (!this.following) return false;
    this.setView("behind", false);
    this.quiet = false;
    this.dropHand();
    this.zoom = this.clampZoom(FOLLOW_ZOOM);
    return true;
  }

  /**
   * A key pressed on the map: F starts or ends Follow of the selected train and O starts it circling; while
   * following, the left and right arrows turn the view, Shift with up or down tilts it, up, down, plus and minus
   * change the distance, O circles and stops circling, C goes back behind the train and N switches to north up and
   * back. True when the key was taken, so the map does not also pan or zoom with it.
   */
  key(key: string, hasSelection: boolean, shift = false): boolean {
    const letter = key.length === 1 ? key.toLowerCase() : key;
    if (letter === "f") return this.followKey(hasSelection);
    if (letter === "o") return this.circleKey(hasSelection);
    if (!this.following) return false;
    if (letter === "c") return this.resetView();
    if (letter === "n") return this.toggleNorth();
    const tilt = shift ? TILT_KEYS[key] : undefined;
    if (tilt !== undefined) return this.tiltBy(tilt);
    const turn = TURN_KEYS[key];
    if (turn !== undefined) return this.turnBy(turn);
    const zoom = ZOOM_KEYS[key];
    return zoom === undefined ? false : this.zoomBy(zoom);
  }

  private followKey(hasSelection: boolean): boolean {
    if (!hasSelection || !this.deps.requestFollow) return false;
    this.deps.requestFollow(!this.following);
    return true;
  }

  private circleKey(hasSelection: boolean): boolean {
    if (this.deps.reducedMotion?.()) return false;
    if (this.following) return this.setView(this.view === "around" ? "behind" : "around");
    if (!hasSelection || !this.deps.requestFollow) return false;
    this.deps.requestFollow(true, { view: "around" });
    return true;
  }

  /**
   * One frame of the selected train (null without one) and the route of its shape. `at` is the time the frame is
   * shown at, in the milliseconds of `now`; with it the camera moves by the time between two pictures, whenever the
   * frame arrived.
   */
  frame(
    selected: FollowSelected | null,
    route: FollowRoute | undefined,
    pendingFlight: boolean,
    at?: number,
  ): void {
    const now = at !== undefined && Number.isFinite(at) ? at : this.deps.now();
    if (this.following && selected && !pendingFlight && hasPlace(selected)) {
      this.chase(selected, now);
    } else if (!this.following) this.settle();
    this.fitRoute(selected, route);
  }

  private chase(selected: FollowSelected, now: number): void {
    const { map } = this.deps;
    if (this.pointers.size > 0) {
      this.rig.release();
      return;
    }
    const still = this.deps.reducedMotion?.() ?? false;
    if (still && this.view === "around") {
      this.view = "north";
      this.deps.onView?.("north", false);
    }
    const seeding = !this.rig.seeded;
    const stands = seeding || this.pose === null ? map.pose() : this.pose;
    const centre = still ? selected : this.anchor(selected, stands, this.view);
    if (seeding) {
      this.engage(stands, centre, still);
      this.lastAt = now;
    } else if (!still) {
      this.takeNewAnchor(selected, stands, centre);
    }
    this.anchored = this.view;
    const gap = Math.max(0, (now - this.lastAt) / 1000);
    const dt = Math.min(MAX_STEP_S, gap);
    this.lastAt = now;
    this.takeTurnRound(selected.bearing, centre, seeding || still || gap >= TURN_ROUND_ON_TIME_S);
    const target =
      this.view === "around" && !still
        ? this.aroundTarget(selected, centre, dt)
        : this.target(selected, centre, still);
    const pose = this.rig.step(target, dt, still, gap);
    this.posed = target.hand ?? NO_HAND;
    this.pendingTurn = 0;
    this.pose = pose;
    const view = this.lookAt(selected, stands, pose, dt, still);
    this.lastZoom = view.pose.zoom;
    this.place(view.pose, view.height);
    if (this.zoomedOutOfAuto(pose, target)) this.end("north", false);
  }

  /**
   * Puts the camera on a pose, looking at `height` where Follow holds it. A pose that is not a number anywhere never
   * reaches the map: the rig lets go and takes the camera up again as it stands in the next frame.
   */
  private place(pose: ChasePose, height: number | undefined): void {
    if (!isFinitePose(pose)) {
      this.rig.release();
      this.pose = null;
      return;
    }
    this.deps.map.jumpTo({
      center: [pose.lng, pose.lat],
      zoom: pose.zoom,
      bearing: pose.bearing,
      pitch: pose.pitch,
      padding: pose.padding,
      ...(height === undefined ? {} : { elevation: height }),
    });
  }

  /**
   * The pose and the height the camera looks at in this frame on the relief; on a flat map the pose as it is and no
   * height. Follow takes the height over from the map at the height the map's centre stands at, lets it follow the
   * train's own height on a spring (`LookHeight`) and gives it back when it ends. The relief counts under the centre
   * and under the camera itself. Under a ridge (a train in a tunnel) the camera stands back on a spring of its own
   * (`StandBack`) and keeps looking at the train, which so stays in the picture.
   */
  private lookAt(
    selected: FollowSelected,
    stands: ChasePose,
    pose: ChasePose,
    dt: number,
    still: boolean,
  ): { pose: ChasePose; height: number | undefined } {
    const { map } = this.deps;
    const centred = map.holdHeight ? map.ground?.(pose.lng, pose.lat) : undefined;
    if (centred === undefined) {
      this.giveHeightBack(false);
      return { pose, height: undefined };
    }
    const viewHeight = this.deps.viewport?.().height ?? VIEW_HEIGHT_PX;
    const backed = this.backedOff(pose, this.standBack.value);
    const foot = cameraFoot(backed, viewHeight);
    const ground = higherGround(centred, map.ground?.(foot.lng, foot.lat));
    const cover =
      ground === null || selected.z === undefined || !Number.isFinite(selected.z)
        ? 0
        : ground - selected.z;
    const back = this.standBack.step(
      standBackZoom(cover, cameraAbove(pose, viewHeight)),
      dt,
      still,
    );
    const view = this.backedOff(pose, back);
    const above = cameraAbove(view, viewHeight);
    const wanted = wantedHeight(selected.z, ground, above);
    if (!this.look.seeded) {
      if (wanted === undefined) return { pose: view, height: undefined };
      this.look.seed(map.ground?.(stands.lng, stands.lat) ?? centred ?? wanted);
      map.holdHeight?.(true);
    }
    return {
      pose: view,
      height: this.look.step(wanted ?? this.look.value, ground, above, dt, still),
    };
  }

  private backedOff(pose: ChasePose, back: number): ChasePose {
    return back > 0 ? { ...pose, zoom: pose.zoom - back } : pose;
  }

  /**
   * Gives the height the camera looks at back to the map. At rest (`settled`, no hand on the map and no flight) the
   * centre first moves onto the relief with the camera where it is, so nothing shows; under a hand or a flight the
   * map does that itself when the movement ends.
   */
  private giveHeightBack(settled: boolean): void {
    this.standBack.reset();
    if (!this.look.seeded) return;
    const { map } = this.deps;
    const height = this.look.value;
    this.look.release();
    const viewport = this.deps.viewport?.();
    const atRest = settled && this.pointers.size === 0 && !map.isMoving();
    if (atRest && viewport && map.ground) {
      const ground = (lng: number, lat: number) => map.ground?.(lng, lat);
      const next = regrounded(map.pose(), height, ground, viewport.height);
      if (next) map.jumpTo({ center: [next.lng, next.lat], zoom: next.zoom });
    }
    map.holdHeight?.(false);
  }

  /**
   * A Follow that started by itself ends once the reader has zoomed out of it and the view has come to rest below
   * `AUTO_FOLLOW_OFF_ZOOM`: the map is then free again, and zooming back in on the train may start it once more.
   * It ends at rest, so the zoom the reader asked for is carried out and nothing stops short.
   */
  private zoomedOutOfAuto(pose: ChasePose, target: ChaseTarget): boolean {
    if (!this.auto || target.zoom >= AUTO_FOLLOW_OFF_ZOOM) return false;
    return Math.abs(pose.zoom - target.zoom) < ZOOM_TOUCHED;
  }

  /** Takes the camera over as it stands: from here on the rig alone moves it. */
  private engage(
    stands: ChasePose,
    centre: { readonly lon: number; readonly lat: number },
    still: boolean,
  ): void {
    this.deps.endGesture();
    this.deps.liftZoomLimit?.(true);
    this.lifted = this.deps.liftZoomLimit !== undefined;
    if (this.startPitch === null) this.startPitch = stands.pitch;
    if (this.view === "around" && !still && !this.circling) this.enterAround(stands);
    this.rig.seed(stands, { lng: centre.lon, lat: centre.lat, hand: still ? NO_HAND : this.posed });
    this.zoom = this.startZoom(stands.zoom, still);
  }

  /**
   * The view changed, and with it the point on the track the camera centres (half the train behind the head, or
   * the middle of the first car). The rig takes the difference up, so the camera glides to the new point.
   */
  private takeNewAnchor(
    selected: FollowSelected,
    stands: ChasePose,
    centre: { readonly lon: number; readonly lat: number },
  ): void {
    if (this.anchored === null || this.anchored === this.view) return;
    const before = this.anchor(selected, stands, this.anchored);
    this.rig.absorb({ lng: centre.lon - before.lon, lat: centre.lat - before.lat });
  }

  /** The view of a camera that circles the train: the circle's bearing, a breathing pitch and zoom, the train in the middle. */
  private aroundTarget(
    selected: FollowSelected,
    centre: { readonly lon: number; readonly lat: number },
    dt: number,
  ): ChaseTarget {
    const holding = this.deps.now() - this.handAt < AROUND_HOLD_MS;
    this.circle.step(dt, selected.bearing, this.handTurn, holding);
    this.deps.followPitch?.(true);
    this.back = 0;
    const padding = this.deps.padding();
    const viewport = this.deps.viewport?.();
    this.aroundFit = viewport
      ? fitZoom(selected.lengthM ?? 0, { width: viewport.width, padding, lat: selected.lat })
      : FOLLOW_ZOOM;
    const zoom = this.aroundFit + this.zoomNudge + this.circle.zoomSwing;
    return {
      lng: centre.lon,
      lat: centre.lat,
      zoom: Math.min(this.ceiling(), Math.max(FOLLOW_MIN_ZOOM, zoom)),
      bearing: this.circle.bearing,
      pitch: AROUND_PITCH + this.circle.pitchSwing,
      padding,
      hand: { turn: this.handTurn, tilt: this.tilt },
    };
  }

  /** What a hand added to the view: nothing under reduced motion, and no tilt where the pitch is left alone. */
  private hand(still: boolean): HandOffset {
    if (still) return NO_HAND;
    return { turn: this.handTurn, tilt: this.basePitch() === undefined ? 0 : this.tilt };
  }

  /** The view Follow wants of the train in this frame. */
  private target(
    selected: FollowSelected,
    centre: { readonly lon: number; readonly lat: number },
    still: boolean,
  ): ChaseTarget {
    const behind = this.view === "behind" && !still;
    this.back = this.quiet ? 0 : standBack(selected.lengthM ?? 0, still);
    const wanted = (this.zoom ?? FOLLOW_ZOOM) - this.back;
    const base = this.basePitch();
    const stands = this.pose ?? this.deps.map.pose();
    if (this.closing) this.closing = !this.closeTo(stands, centre);
    const hand = this.hand(still);
    return {
      lng: centre.lon,
      lat: centre.lat,
      zoom: Math.min(wanted, this.ceiling()),
      bearing: behind
        ? (selected.bearing ?? 0) + FOLLOW_ORBIT_DEG + this.turn
        : still
          ? 0
          : this.turn,
      pitch: base ?? this.flatPitch ?? stands.pitch - hand.tilt,
      padding: (this.deps.followPadding ?? this.deps.padding)(behind),
      hand,
      ...(this.closing ? { centreRate: QUIET_CENTRE_RATE } : {}),
    };
  }

  /**
   * The pitch the view rests at before a tilt by hand: Follow's own, the circle's, the pitch a quiet start found, or
   * undefined where Follow leaves the pitch alone (the tilt switch is off).
   */
  private basePitch(): number | undefined {
    if (this.view === "around" && !this.deps.reducedMotion?.()) return AROUND_PITCH;
    const pitch = this.deps.followPitch?.();
    if (pitch === undefined) return undefined;
    return this.quiet && this.startPitch !== null ? Math.min(pitch, this.startPitch) : pitch;
  }

  private closeTo(stands: ChasePose, centre: { readonly lon: number; readonly lat: number }) {
    const east = (stands.lng - centre.lon) * Math.cos((centre.lat * Math.PI) / 180);
    return Math.hypot(east, stands.lat - centre.lat) * METRES_PER_DEGREE < QUIET_CLOSE_M;
  }

  /**
   * A train that turned round at a terminus runs the other way from what was its tail, so the point the camera
   * centres moves by up to the length of the train in one frame. The camera glides there whatever the distance; the
   * rig's own rule would cut over a short one. `fresh` frames (the first, a late one) have nothing to compare with.
   */
  private takeTurnRound(
    heading: number | undefined,
    centre: { readonly lon: number; readonly lat: number },
    fresh: boolean,
  ): void {
    const last = this.last;
    this.last = heading === undefined ? null : { heading, lon: centre.lon, lat: centre.lat };
    if (fresh || !last || heading === undefined) return;
    if (Math.abs(shortestTurn(last.heading, heading)) < TURNED_ROUND_DEG) return;
    const east = (centre.lon - last.lon) * Math.cos((centre.lat * Math.PI) / 180);
    const metres = Math.hypot(east, centre.lat - last.lat) * METRES_PER_DEGREE;
    if (metres > TURN_ROUND_MAX_M) return;
    this.rig.absorb({ lng: centre.lon - last.lon, lat: centre.lat - last.lat });
  }

  /**
   * The distance Follow takes up: close enough for the 3D cars when it starts, the visitor's own once they pinched
   * while following, and no dive at all under reduced motion.
   */
  private startZoom(stands: number, still: boolean): number {
    const pinched =
      this.zoom !== null &&
      this.lastZoom !== null &&
      Math.abs(stands - this.lastZoom) > ZOOM_TOUCHED;
    if (pinched) return this.clampZoom(stands);
    if (this.zoom !== null) return this.zoom;
    if (this.quiet) return this.clampZoom(stands);
    return this.clampZoom(Math.max(stands, still ? SELECT_MIN_ZOOM : FOLLOW_ZOOM));
  }

  /**
   * The point on the track the camera centres: behind the head by half the train, at most the cap, or for a camera
   * that circles the middle of the first car; never further than the safe radius of the view as it stands, so the
   * head stays in the frame while the camera turns.
   */
  private anchor(
    selected: FollowSelected,
    stands: ChasePose,
    view: FollowView,
  ): { lon: number; lat: number } {
    const lengthM = selected.lengthM ?? 0;
    if (!(selected.behind && lengthM > 0)) return selected;
    const around = view === "around";
    const radius = this.safeRadius(stands, selected.lat, around);
    return selected.behind(around ? pivotBackM(lengthM, radius) : anchorBackM(lengthM, radius));
  }

  /**
   * The safe radius of the view as it stands. For a camera that circles it is the smallest the breathing of zoom
   * and pitch comes to, so the point it turns about does not slide along the track with the breath and the head
   * stays in the frame at its closest and at its flattest.
   */
  private safeRadius(stands: ChasePose, lat: number, steady: boolean): number {
    const viewport = this.deps.viewport?.();
    if (!viewport) return Number.POSITIVE_INFINITY;
    const view = { width: viewport.width, height: viewport.height, padding: stands.padding, lat };
    if (!steady) return safeRadiusM({ ...view, pitch: stands.pitch, zoom: stands.zoom });
    const pitch = stands.pitch - this.circle.pitchSwing;
    const zoom = stands.zoom - this.circle.zoomSwing + AROUND_ZOOM_SWING;
    return Math.min(
      safeRadiusM({ ...view, pitch: pitch - AROUND_PITCH_SWING, zoom }),
      safeRadiusM({ ...view, pitch: pitch + AROUND_PITCH_SWING, zoom }),
    );
  }

  /** The distance kept within what Follow shows: standing back for a long train does not cost the closest view. */
  private clampZoom(zoom: number): number {
    return Math.min(this.ceiling() + this.back, Math.max(FOLLOW_MIN_ZOOM, zoom));
  }

  private ceiling(): number {
    if (!this.deps.liftZoomLimit) return this.restZoom();
    return this.deps.ceiling?.() ?? FOLLOW_MAX_ZOOM;
  }

  private restZoom(): number {
    return this.deps.maxZoom ?? Number.POSITIVE_INFINITY;
  }

  private release(): void {
    this.giveHeightBack(true);
    this.rig.release();
    this.pose = null;
    this.last = null;
    this.zoom = null;
    this.lastZoom = null;
  }

  private dropZoomLimit(): void {
    this.lifted = false;
    this.deps.liftZoomLimit?.(false);
  }

  /**
   * Follow turned the map and came closer than the map goes on its own. Once it is over and the map rests, the map
   * turns back north. After a drag that is all: the map keeps its zoom and the lifted limit while the train stays
   * selected. Otherwise it also stands back to its own closest zoom, and only then the zoom limit drops, so nothing
   * snaps. While a line or a journey has the camera the way back waits: that view's flight places the map and
   * `handOver` ends the wait.
   */
  private settle(): void {
    if (this.settling === "no" || this.pointers.size > 0 || this.deps.map.isMoving()) return;
    if (this.deps.guestCamera?.()) return;
    const stands = this.deps.map.pose();
    const flat = this.flatPitch;
    const level = flat === null || Math.abs(stands.pitch - flat) < TURNED_DEG;
    const north = Math.abs(stands.bearing) < TURNED_DEG && level;
    const pitch = flat === null ? {} : { pitch: flat };
    if (this.settling === "north") {
      if (north) {
        this.settling = "no";
        this.flatPitch = null;
        if (this.lifted) this.deps.liftZoomLimit?.(true);
        return;
      }
      this.deps.map.easeTo({
        bearing: 0,
        ...pitch,
        duration: this.deps.flightMs(NORTH_MS),
        essential: true,
      });
      return;
    }
    const rest = this.restZoom();
    if (north && stands.zoom <= rest + ZOOM_TOUCHED) {
      this.settling = "no";
      this.flatPitch = null;
      this.dropZoomLimit();
      return;
    }
    const duration = Math.min(
      REST_MAX_MS,
      NORTH_MS + REST_MS_PER_ZOOM * Math.max(0, stands.zoom - REST_MS_FROM_ZOOM),
    );
    this.deps.map.easeTo({
      bearing: 0,
      zoom: Math.min(stands.zoom, rest),
      ...pitch,
      duration: this.deps.flightMs(duration),
      essential: true,
    });
  }

  /**
   * Follow ends from inside the map; `settle` is how the map comes to rest: only north up, or also back to its own
   * zoom. `byReader` says the reader took the map (a drag, a pan key), not another view or Follow itself.
   */
  private end(settle: "north" | "rest", byReader: boolean): void {
    if (!this.following) return;
    this.following = false;
    this.settling = settle;
    if (byReader) this.suppressed = true;
    this.release();
    this.deps.onFollowEnd();
  }

  private fitRoute(selected: FollowSelected | null, route: FollowRoute | undefined): void {
    if (!(this.routeRequested && selected && route?.legKey === selected.legKey)) return;
    const { ahead } = splitRoute(route.path, selected.vertex, selected.lon, selected.lat);
    const bounds = routeBounds(ahead);
    if (!bounds) return;
    this.routeRequested = false;
    this.end("rest", false);
    this.deps.endGesture();
    const padding = this.deps.padding();
    this.deps.map.setPadding(padding);
    const fit = (margin: ViewPadding) =>
      this.deps.map.cameraForBounds(bounds, { padding: margin, maxZoom: ROUTE_MAX_ZOOM });
    const camera = fit(routeMargin(padding, this.deps.viewport?.())) ?? fit(NO_MARGIN);
    if (!camera) return;
    const pitch = this.deps.routePitch?.();
    this.deps.map.easeTo({
      ...camera,
      bearing: 0,
      padding,
      ...(pitch === undefined ? {} : { pitch }),
      duration: this.deps.flightMs(FIT_MS),
      essential: true,
    });
  }
}
