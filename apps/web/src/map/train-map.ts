import type { Layer } from "@deck.gl/core";
import { MapLibreOverlay } from "@deck.gl/maplibre";
import {
  type CameraForBoundsOptions,
  type EaseToOptions,
  type FitBoundsOptions,
  type FlyToOptions,
  LngLat,
  type LngLatBoundsLike,
  Map as MapLibreMap,
  setWorkerUrl,
} from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { CarModels, pickedCarKey, selectedMarkerFade, trainTops } from "../cars/car-layers.ts";
import { loadWithRetry } from "../cars/load-retry.ts";
import { warnCars } from "../cars/warn.ts";
import { STEPPING_HOOKS } from "../e2e-hooks.ts";
import type { Place } from "../inview/model.ts";
import { adoptEarlyWorker, takeEarlyWorker } from "../live/early-start.ts";
import type { PlaybackState } from "../live/playback/driver.ts";
import { liveConfigOf, overrideModeOf } from "../live/source.ts";
import { liveTrainId } from "../live/train-ids.ts";
import type { ColourMode } from "../modes/colour-mode.ts";
import { DEFAULT_LABEL_MODE, LABEL_MIN_ZOOM, type LabelMode } from "../modes/label-mode.ts";
import type { OperatorGroup } from "../modes/operator-groups.ts";
import type { CategoryKey } from "../motion/categories.ts";
import type { Frame, SelectedFrame } from "../motion/frame.ts";
import type {
  ContinuityTotals,
  DataStatus,
  LiveDiagnostics,
  LiveSelectionInfo,
  NearestTrains,
  PlaybackCommand,
  SelectionStops,
} from "../motion/protocol.ts";
import { createMotionClient, type MotionClient } from "../motion/worker-client.ts";
import type { ProfileHover, ProfileOverlay } from "../profile/model.ts";
import { isPitched } from "../signature/camera-plan.ts";
import { fadeIn } from "../signature/fade.ts";
import { SelectionCamera, type SignatureMap } from "../signature/selection-camera.ts";
import { SelectionMoment } from "../signature/selection-moment.ts";
import { colorValue, hexToRgb, type ThemeName, trainPalette } from "../theme/tokens.ts";
import {
  AUTO_FOLLOW_ZOOM,
  type AutoFollowGate,
  AutoFollowWatch,
  autoFollowOpen,
  autoFollowReady,
  keepPan,
  keepShift,
  mapWheelZoom,
  onTrain,
  WheelAim,
  wheelFollowReady,
} from "./auto-follow.ts";
import type { ScreenBox } from "./badge-stack.ts";
import { type WatchedMap, watchBaseMap } from "./base-map-watch.ts";
import { FOLLOW_MAX_ZOOM } from "./camera-constants.ts";
import { CameraLimit, type CameraOwner, CameraOwnership, type GuestOwner } from "./camera-owner.ts";
import { type CheckSnapshot, snapshotOf } from "./check-hook.ts";
import { createChevronAtlas } from "./chevron-atlas.ts";
import { createDragRelease, type DragRelease } from "./drag-release.ts";
import { easeOutDesign } from "./easing.ts";
import {
  FollowController,
  type FollowMap,
  type FollowSelected,
  type FollowStart,
  type FollowView,
} from "./follow-controller.ts";
import { followCeiling, restZoom } from "./follow-framing.ts";
import { mapTurnTakes, OrbitDrag, orbitTakes, shiftWheelTurn } from "./follow-gestures.ts";
import { TwoFingerSteer } from "./follow-touch.ts";
import { FramePacer, mapBusy, wakingWorker } from "./frame-pacer.ts";
import { nearestTrains, type ProbedTrain } from "./frame-probe.ts";
import { geoFilesFor } from "./geo-base.ts";
import { type GuestBounds, type GuestCamera, type GuestFit, GuestFlights } from "./guest-camera.ts";
import { HoverCursor, REPICK_MS } from "./hover-cursor.ts";
import {
  badgeFontReady,
  badgeOpacity,
  type DrawnBadge,
  type LabelItem,
  labelItems,
  selectedItem,
  TrainBadges,
} from "./label-layer.ts";
import { focusLand } from "./land-focus.ts";
import { mapBearing } from "./map-bearing.ts";
import { type LookState, lookStyle, MapLook } from "./map-look.ts";
import { MapTurn } from "./map-turn.ts";
import { onMediaChange, pickingRadius } from "./media.ts";
import { OverviewFit } from "./overview-fit.ts";
import type { FitCamera } from "./pitched-fit.ts";
import { ProfileLayers } from "./profile-layers.ts";
import { drawsEveryFrame, type GateView, nearScale, RepaintGate } from "./repaint-gate.ts";
import { acceptRoute, type RouteSlot } from "./route-slot.ts";
import { RouteSplitter, type SplitRoute } from "./route-split.ts";
import {
  FOLLOWED_ROOF_RGB,
  headOfPath,
  ownTrackLayers,
  pointBehind,
  selectedTrainLength,
  tailOfPath,
} from "./selection-ground.ts";
import { type CameraPose, SlotEase } from "./slot-ease.ts";
import { GERMANY_BOX, hardBounds, type LngLatLike, unionBounds } from "./soft-bounds.ts";
import { attachSoftBounds, type SoftBounds } from "./soft-bounds-control.ts";
import { measureNameText, stationNameBoxes } from "./station-name-boxes.ts";
import { type NamedPlaceMap, watchNamedPlaces } from "./stations/named-place-watch.ts";
import { MAIN_STATION_NAMES_LAYER_ID } from "./stations/station-layers.ts";
import type { SteppedLoop } from "./stepped-frames.ts";
import { TERRAIN_SOURCE_ID } from "./style/build-style.ts";
import type { LandCode, MapStyleKind } from "./style/map-styles.ts";
import { themeForStyle } from "./style/map-styles.ts";
import type { OverlayOf } from "./style/overlay.ts";
import { mapPalette } from "./style/palette.ts";
import { BridgeDeck } from "./terrain/bridge-deck.ts";
import type { DeckWindows } from "./terrain/deck-windows.ts";
import { markerLiftM, selectedCover } from "./terrain/elevation.ts";
import { MeasureRetry } from "./terrain/measure-retry.ts";
import { ReliefControl, TERRAIN_MAX_PITCH, TERRAIN_PITCH } from "./terrain/relief-control.ts";
import { type FitMap, TiltedFits } from "./tilted-fits.ts";
import { TracksSettled } from "./tracks-settled.ts";
import {
  buildTrainLayers,
  chevronOpacity,
  chevronPixels,
  drawnAlpha,
  drawnIds,
} from "./train-layers.ts";
import {
  COUNTRY_ROOM_MIN,
  countryPadding,
  countryRoom,
  planningPadding,
  type ViewPadding,
  viewPadding,
} from "./view-padding.ts";

setWorkerUrl(maplibreWorkerUrl);

const GERMANY_BOUNDS: [[number, number], [number, number]] = [
  [GERMANY_BOX.west, GERMANY_BOX.south],
  [GERMANY_BOX.east, GERMANY_BOX.north],
];
const PHONE_QUERY = "(max-width: 640px)";
const FOCUS_FLIGHT_MS = 900;
const MAX_ZOOM = 17;
/** A click on a +N chip zooms in this far on the pile it names, where its trains part and each badge finds a place. */
const CHIP_ZOOM_STEP = 1.5;
const CHIP_ZOOM_MS = 600;
const INTERACTION_EVENTS = ["pointerdown", "wheel", "keydown"] as const;
const NO_PLACES: readonly string[] = [];
/** The followed train's own track is drawn this far behind its tail and ahead of its nose. */
const OWN_TRACK_M = 1200;
/** After the press that turned the view ends, the browser menu stays away this long: Windows opens it on release. */
const MENU_HOLD_MS = 500;
/** A camera whose zoom changed by more than this since the entrance stood it back was placed by something else. */
const INTRO_MOVED_ZOOM = 0.01;
/** The press that turned the view, or only waited to, picks nothing on the map for this long after it ends. */
const TURN_PICK_HOLD_MS = 300;
const TOUCH_EVENTS = ["touchstart", "touchmove", "touchend", "touchcancel"] as const;

export interface TrainMapOptions {
  readonly container: HTMLElement;
  readonly style: MapStyleKind;
  readonly labelLanguage: string;
  readonly buildings: boolean;
  /** The relief is on from the first frame, so the style is built once and the map starts tilted. */
  readonly terrain3d: boolean;
  /** A selection tilts the map: the user's switch, on by default. */
  readonly selectionTilt?: boolean;
  /** The map stays with a selected train the reader zoomed in on: the user's switch, on by default. */
  readonly autoFollow?: boolean;
  readonly onSelect: (id: string | null) => void;
  readonly onStatus: (status: DataStatus) => void;
  readonly onLiveSelectionInfo: (info: LiveSelectionInfo | null) => void;
  readonly onSelectionDrawn: (drawn: boolean, key: number) => void;
  readonly onZoom: (zoom: number) => void;
  readonly onInteract: () => void;
  /** The user moved or zoomed the map (a drag, wheel, keys, pinch or the zoom buttons); not a camera flight the page started. */
  readonly onUserMove?: () => void;
  readonly onFollowEnd: () => void;
  /**
   * The map asked to start or end Follow of the selected train: the F or O key, or a turn of the view that started
   * it. `start` names the view when it is not the reader's usual one, and whether it started without a dive.
   */
  readonly onFollowRequest?: (on: boolean, start?: FollowStart) => void;
  /** The view of Follow changed on the map; `byHand` is false where Follow changed it itself. */
  readonly onFollowView?: (view: FollowView, byHand: boolean) => void;
  /** Whether a card or panel holds the left slot of the desktop shell, read each time the view is fitted. */
  readonly leftSlotOpen?: () => boolean;
  readonly onPlayback?: (state: PlaybackState | null) => void;
  /** Where each stop of the selected train lies on its drawn route (fractional vertex indices), null when unknown. */
  readonly onRouteStops?: (stops: SelectionStops | null) => void;
  /** The segment profile leg under the pointer or tapped; null when none. */
  readonly onProfileHover?: (hover: ProfileHover | null) => void;
}

export type { GuestCamera, GuestFit } from "./guest-camera.ts";

/**
 * The name the selected train holds the zoom limit under: Follow lifts it, and it stays lifted after a drag ended
 * Follow for as long as the train stays selected.
 */
const ZOOM_HOLD = "selection";

/** Deck layers a view outside the train map adds: under the trains, and over everything the map draws. */
export interface GuestLayers {
  readonly under: readonly Layer[];
  readonly over: readonly Layer[];
}

/** What lies on the map under the trains and answers a click or the pointer where no train is. */
export interface GroundTargets {
  /** True when the click was taken, so it does not clear the selection. */
  click(x: number, y: number): boolean;
  /** True when the pointer is over something to press; null when it left the map or is over a train. */
  hover(point: { readonly x: number; readonly y: number } | null): boolean;
}

const EARTH_CIRCUMFERENCE_M = 40_075_016.686;
const VIEW_MARGIN = 1.15;
/** Zoom from which the page fetches the train models, a little before the car tier. */
const CAR_LOAD_ZOOM = 15.3;
/** Segments that wait for their terrain tile are measured again at most this often. */
const DECK_RETRY_MS = 1000;
/** Terrain lookups one frame spends on measuring the deck: about 1,300 segments, a few milliseconds. */
const DECK_LOOKUPS_PER_FRAME = 4000;

/** Probe runs only: `?carCull=0` places cars beyond the screen too, for frame budget runs. */
function carCullOverride(search: string): boolean {
  const params = new URLSearchParams(search);
  return !(params.has("probe") && params.get("carCull") === "0");
}

/** Probe runs only: `?carRadiusKm=` widens the car tier to load the frame budget with many trains. */
function carRadiusOverride(search: string): number | undefined {
  const params = new URLSearchParams(search);
  const km = Number(params.get("carRadiusKm"));
  return params.has("probe") && km > 0 ? km * 1000 : undefined;
}

const WHEEL_ZOOM_PER_PIXEL = 1 / 450;
const WHEEL_ZOOM_PER_LINE = 1 / 12;
const PINCH_ZOOM_PER_PIXEL = 1 / 100;
const WHEEL_ZOOM_MAX = 0.6;

/** The zoom change of one wheel event: a wheel notch, a line, or a trackpad pinch (which arrives with ctrlKey). */
export function wheelZoom(event: {
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
}): number {
  const rate =
    event.deltaMode === 1
      ? WHEEL_ZOOM_PER_LINE
      : event.ctrlKey
        ? PINCH_ZOOM_PER_PIXEL
        : WHEEL_ZOOM_PER_PIXEL;
  return Math.max(-WHEEL_ZOOM_MAX, Math.min(WHEEL_ZOOM_MAX, -event.deltaY * rate));
}

interface PickInfo {
  readonly index: number;
  readonly layer?: { readonly id: string; readonly props?: unknown } | null;
  readonly object?: { readonly leg?: number } | null;
  readonly x?: number;
  readonly y?: number;
}

const PROFILE_LAYER = /^profile-/;
/** The pointer has to move this far over a profile leg before the tooltip follows. */
const HOVER_MOVE_PX = 3;
/** The camera counts as tilted from this pitch, so the profile curtain is drawn. */
const CURTAIN_MIN_PITCH = 5;

function profileHoverOf(info: PickInfo): ProfileHover | null {
  const leg = info.object?.leg;
  if (!PROFILE_LAYER.test(info.layer?.id ?? "") || typeof leg !== "number") return null;
  return { leg, x: info.x ?? 0, y: info.y ?? 0 };
}

export class TrainMap {
  private readonly options: TrainMapOptions;
  private readonly map: MapLibreMap;
  private readonly look: MapLook;
  private readonly stopNamedPlaces: () => void;
  private readonly softBounds: SoftBounds;
  private readonly dragRelease: DragRelease;
  private overlay: MapLibreOverlay | undefined;
  private readonly client: MotionClient;
  private readonly worker: Worker;
  private readonly startedEarly: boolean;
  private readonly atlas: HTMLCanvasElement;
  private readonly phone = window.matchMedia(PHONE_QUERY);
  private readonly reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  private readonly ids: string[][] = [[], []];
  private latest: Frame | undefined;
  private route: RouteSlot | undefined;
  private profile: ProfileOverlay | null = null;
  private readonly profileLayers = new ProfileLayers();
  private profileHover: ProfileHover | null = null;
  private ground: GroundTargets | undefined;
  private readonly guests = new Map<string, GuestLayers>();
  private readonly splitter = new RouteSplitter();
  private readonly bridges = new BridgeDeck();
  private readonly deckRetry = new MeasureRetry(DECK_RETRY_MS);
  private deckWindows: DeckWindows | undefined;
  private selectedId: string | null = null;
  private theme: ThemeName;
  private hiddenCategories: readonly CategoryKey[] = [];
  private introHidden: readonly CategoryKey[] = [];
  private introCamera = false;
  private introZoom = Number.NaN;
  private trainFade = 1;
  private trainDim: { share: number; bright: readonly number[] } = { share: 1, bright: [] };
  private hiddenOperatorGroups: readonly OperatorGroup[] = [];
  private colourMode: ColourMode = "category";
  private labelMode: LabelMode = DEFAULT_LABEL_MODE;
  private labels: (string[] | undefined)[] = [undefined, undefined];
  private labelItemList: LabelItem[] = [];
  private readonly badges = new TrainBadges();
  private badgesShown = false;
  private routeShown: SplitRoute | undefined;
  private probeHiddenLayer: string | null = null;
  private readonly follow: FollowController;
  private readonly camera = new CameraOwnership();
  private readonly pitchLimit: CameraLimit;
  private readonly zoomLimit: CameraLimit;
  private readonly guestFlights: GuestFlights;
  private readonly signature: SelectionCamera;
  private readonly moment: SelectionMoment;
  private selectionTilt: boolean;
  private autoFollow: boolean;
  private readonly autoWatch = new AutoFollowWatch();
  private readonly wheelAim = new WheelAim();
  private wheelOnTrain = false;
  private keepSuppressed = false;
  private keptAt: number | null = null;
  private viewport: { width: number; height: number } | null = null;
  private readonly relief: ReliefControl;
  private frameRequest = 0;
  private disposed = false;
  private readonly cars = new CarModels(() => this.render());
  private readonly repaintGate = new RepaintGate();
  private readonly pacer = new FramePacer();
  private readonly tracks = new TracksSettled();
  private readonly repaintAlways = drawsEveryFrame(window.location.search);
  private bridgesDrawn = 0;
  private viewSent = "";
  private cameraChanged = true;
  private viewInputs:
    | { ready: readonly string[]; following: boolean; theme: ThemeName }
    | undefined;
  private zoomRequested = false;
  private carsRequested = false;
  private cancelCarLoad: (() => void) | undefined;
  private readonly carRadiusM = carRadiusOverride(window.location.search);
  private readonly carCull = carCullOverride(window.location.search);
  private readonly stopWatchingPhone: () => void;
  private readonly orbit = new OrbitDrag({
    begin: () => this.beginOrbit(),
    turnBy: (degrees, fast) => this.follow.turnBy(degrees, fast),
    tiltBy: (degrees) => this.follow.tiltBy(degrees),
    turnRelease: (speed) => this.follow.turnRelease(speed),
  });
  private readonly hover = new HoverCursor();
  private hoverTimer: number | undefined;
  private readonly mapTurn = new OrbitDrag(
    new MapTurn({
      map: {
        getBearing: () => this.map.getBearing(),
        getPitch: () => this.map.getPitch(),
        getMaxPitch: () => this.map.getMaxPitch(),
        jumpTo: (camera) => this.map.jumpTo(camera),
        easeTo: (camera) => this.map.easeTo(camera),
        stop: () => this.map.stop(),
      },
      reducedMotion: () => this.reducedMotion.matches,
      ended: () => this.turnedByHand(),
    }),
  );
  private drag: OrbitDrag = this.orbit;
  private swallowClick = false;
  private turnEndedAt = Number.NEGATIVE_INFINITY;
  private readonly fingers = new TwoFingerSteer({
    turnBy: (degrees, fast) => this.follow.turnBy(degrees, fast),
    tiltBy: (degrees) => this.follow.tiltBy(degrees),
    zoomBy: (delta) => this.follow.zoomBy(delta),
  });
  private fingersSteer = false;

  constructor(options: TrainMapOptions) {
    this.options = options;
    this.selectionTilt = options.selectionTilt ?? true;
    this.autoFollow = options.autoFollow ?? true;
    this.theme = themeForStyle(options.style);
    this.atlas = createChevronAtlas();
    const terrain3d = options.terrain3d && options.style === "terrain";
    const look: LookState = {
      style: options.style,
      labelLanguage: options.labelLanguage,
      focus: null,
      terrain3d,
      buildings: options.buildings,
      quietPlaces: NO_PLACES,
    };
    const origin = window.location.origin;
    const files = geoFilesFor(origin);
    const style = lookStyle(look, origin, undefined, files.data);
    this.map = new MapLibreMap({
      container: options.container,
      style,
      bounds: GERMANY_BOUNDS,
      fitBoundsOptions: { padding: this.paddingFor(false) },
      maxBounds: this.hardBoundsForView(),
      minZoom: 3.5,
      maxZoom: restZoom(
        { style: options.style, terrain3d, pitch: terrain3d ? TERRAIN_PITCH : 0 },
        MAX_ZOOM,
      ),
      pitch: terrain3d ? TERRAIN_PITCH : 0,
      maxPitch: terrain3d ? TERRAIN_MAX_PITCH : 0,
      dragRotate: false,
      touchPitch: false,
      pitchWithRotate: false,
      attributionControl: false,
      fadeDuration: 0,
      canvasContextAttributes: { antialias: true },
    });
    watchBaseMap(this.map as unknown as WatchedMap);
    this.map.touchZoomRotate.disableRotation();
    this.map.keyboard.disableRotation();
    this.look = new MapLook(this.map, look, origin, files, style);
    this.stopNamedPlaces = watchNamedPlaces(this.map as unknown as NamedPlaceMap, (namedPlaces) =>
      this.look.update({ namedPlaces }),
    );
    this.dragRelease = createDragRelease(this.map.getCanvasContainer());
    this.softBounds = attachSoftBounds(this.map, {
      reducedMotion: () => this.reducedMotion.matches,
      selected: () => this.selectedPosition(),
    });
    this.map.on("move", this.onCameraChange);
    this.map.on("resize", () => {
      this.viewport = null;
      this.onCameraChange();
      this.map.setMaxBounds(this.hardBoundsForView());
      this.overviewFit.resized();
    });
    this.map.on("moveend", () => this.overviewFit.settled());
    this.map.on("movestart", (event) => {
      if (event.originalEvent) this.overviewFit.left();
    });
    this.map.on("zoom", () => {
      options.onZoom(this.map.getZoom());
      this.render();
    });
    const onceMoveEnd = (callback: () => void) => {
      this.map.once("moveend", callback);
      return () => {
        this.map.off("moveend", callback);
      };
    };
    this.pitchLimit = new CameraLimit({
      rest: () => (this.look.current.terrain3d ? TERRAIN_MAX_PITCH : 0),
      value: () => this.map.getPitch(),
      apply: (pitch) => this.map.setMaxPitch(pitch),
      isMoving: () => this.map.isMoving(),
      onceMoveEnd,
    });
    this.zoomLimit = new CameraLimit({
      rest: () => restZoom({ ...this.look.current, pitch: this.map.getPitch() }, MAX_ZOOM),
      value: () => this.map.getZoom(),
      apply: (zoom) => this.map.setMaxZoom(zoom),
      isMoving: () => this.map.isMoving(),
      onceMoveEnd,
      settle: (zoom) =>
        this.map.easeTo({ zoom, duration: this.flightMs(300), easing: easeOutDesign }),
    });
    this.map.on("pitch", () => this.zoomLimit.sync());
    this.map.on("styledata", () => this.zoomLimit.sync());
    mapBearing.publish(this.map.getBearing());
    this.map.on("rotate", () => mapBearing.publish(this.map.getBearing()));
    this.relief = new ReliefControl({
      map: {
        getPitch: () => this.map.getPitch(),
        isMoving: () => this.map.isMoving(),
        setMaxPitch: () => this.pitchLimit.sync(),
        easeTo: (options) => this.map.easeTo(options),
        once: (event, callback) => this.map.once(event, callback),
      },
      look: this.look,
      setElevation: (scale) => this.client.setElevation(scale),
      flightMs: (ms) => this.flightMs(ms),
      holdsTilt: () => this.pitchLimit.held,
    });
    this.guestFlights = new GuestFlights({
      map: {
        getBearing: () => this.map.getBearing(),
        getPitch: () => this.map.getPitch(),
        easeTo: (options) => this.map.easeTo(options as EaseToOptions),
        fitBounds: (bounds, options) => this.fits.fitGuest(bounds, options),
      },
      owner: this.camera,
      pitchLimit: this.pitchLimit,
      terrain3d: () => this.look.current.terrain3d,
      terrainPitch: TERRAIN_PITCH,
      flightMs: (ms) => this.flightMs(ms),
      begin: () => {
        this.softBounds.endGesture();
        this.introCamera = false;
      },
      handOver: () => this.follow.handOver(),
    });
    this.signature = new SelectionCamera({
      map: this.signatureMap(),
      owner: this.camera,
      pitchLimit: this.pitchLimit,
      viewport: () => this.viewportSize(),
      padding: () => viewPadding(this.phone.matches, true),
      reducedMotion: () => this.reducedMotion.matches,
      tilt: () => this.selectionTilt,
      terrain3d: () => this.look.current.terrain3d,
      endGesture: () => this.softBounds.endGesture(),
      fade: () => fadeIn(this.map.getCanvasContainer()),
      now: () => performance.now(),
      maxZoom: MAX_ZOOM,
    });
    this.moment = new SelectionMoment(this.signature, () => performance.now());
    this.follow = new FollowController({
      map: this.followMap(),
      padding: () => viewPadding(this.phone.matches, true),
      followPadding: (headingUp) =>
        this.signature.followPadding(this.selectedFrame()?.bearing ?? 0, headingUp),
      followPitch: (always) => this.signature.holdFollowPitch(always),
      routePitch: () => this.signature.routePitch(),
      reducedMotion: () => this.reducedMotion.matches,
      maxZoom: MAX_ZOOM,
      liftZoomLimit: (lifted) => {
        if (!lifted) this.zoomLimit.drop(ZOOM_HOLD);
        else if (this.follow.isFollowing) this.zoomLimit.hold(ZOOM_HOLD, FOLLOW_MAX_ZOOM);
        else this.zoomLimit.hold(ZOOM_HOLD, Math.max(this.followCeiling(), this.map.getZoom()));
      },
      ceiling: () => this.followCeiling(),
      viewport: () => this.viewportSize(),
      flightMs: (ms) => this.flightMs(ms),
      endGesture: () => this.softBounds.endGesture(),
      onFollowEnd: () => {
        this.followEnded();
        options.onFollowEnd();
      },
      ...(options.onFollowRequest ? { requestFollow: options.onFollowRequest } : {}),
      ...(options.onFollowView ? { onView: options.onFollowView } : {}),
      guestCamera: () => this.camera.guest,
      now: () => performance.now(),
    });
    this.map.on("dragstart", () => {
      this.keepSuppressed = true;
      this.wheelOnTrain = false;
      this.follow.dragStart();
      this.signature.moved();
    });
    this.map.on("movestart", (event) => {
      const origin = event.originalEvent as { key?: string } | undefined;
      if (origin?.key?.startsWith("Arrow")) this.keepSuppressed = true;
      this.follow.moveStart(origin);
    });
    const early = takeEarlyWorker();
    this.startedEarly = early !== undefined;
    this.worker =
      early ?? new Worker(new URL("../live/live.worker.ts", import.meta.url), { type: "module" });
    this.client = createMotionClient(
      wakingWorker(this.worker, () => this.pacer.wake(performance.now())),
      {
        onFrame: (frame, path, heights, deck, stops, at) =>
          this.receiveFrame(frame, path, heights, deck, stops, at),
        onStatus: (status) => {
          if (this.tracks.settled(status, performance.now())) this.look.tracksArrived();
          options.onStatus(status);
        },
        onLiveSelection: options.onLiveSelectionInfo,
        onSelectionDrawn: options.onSelectionDrawn,
        ...(options.onPlayback ? { onPlayback: options.onPlayback } : {}),
      },
    );
    if (this.startedEarly) {
      adoptEarlyWorker(this.client, trainPalette(this.theme), this.reducedMotion.matches);
    }
    this.relief.start();
    this.map.on("sourcedata", (event) => {
      if (event.sourceId === TERRAIN_SOURCE_ID && event.tile) this.deckRetry.changed();
    });
    this.map.on("moveend", (event) => {
      this.deckRetry.changed();
      const requested = this.zoomRequested;
      this.zoomRequested = false;
      if (!(event.originalEvent || requested)) return;
      options.onUserMove?.();
      if (!this.follow.isFollowing) this.signature.moved();
    });
    this.map.on("idle", () => {
      if (!this.bridges.pending && this.deckRetry.due(performance.now(), this.bridges.unmeasured)) {
        this.measureDeck();
      }
    });
    this.map.once("load", () => {
      this.attachOverlay();
      void this.look.laender();
    });
    this.stopWatchingPhone = onMediaChange(this.phone, (phone) =>
      this.overlay?.setProps({ pickingRadius: pickingRadius(phone) }),
    );
    document.addEventListener("visibilitychange", this.onVisibility);
    this.reducedMotion.addEventListener("change", this.onReducedMotion);
    this.client.setHidden(document.hidden);
    for (const type of INTERACTION_EVENTS) {
      options.container.addEventListener(type, this.onUserInput, { passive: true });
    }
    options.container.addEventListener("pointerdown", this.onPointerDown, { passive: true });
    options.container.addEventListener("wheel", this.onFollowWheel, { capture: true });
    options.container.addEventListener("dblclick", this.onFollowDoubleClick, { capture: true });
    options.container.addEventListener("keydown", this.onFollowKey, { capture: true });
    options.container.addEventListener("mousedown", this.onOrbitDown, { capture: true });
    options.container.addEventListener("contextmenu", this.onContextMenu, { capture: true });
    options.container.addEventListener("click", this.onOrbitClick, { capture: true });
    for (const type of TOUCH_EVENTS) {
      options.container.addEventListener(type, this.onFingers, { capture: true, passive: false });
    }
    window.addEventListener("pointerup", this.onPointerUp, { passive: true });
    window.addEventListener("pointercancel", this.onPointerUp, { passive: true });
    window.addEventListener("lostpointercapture", this.onCaptureLost, { passive: true });
  }

  setSelected(id: string | null): void {
    if (id === this.selectedId) {
      return;
    }
    this.selectedId = id;
    this.keepSuppressed = false;
    this.wheelOnTrain = false;
    this.moment.select(id);
    this.follow.reset();
    this.route = undefined;
    this.profileHover = null;
    this.client.select(id);
    this.render();
  }

  /** The camera keeps the selected train in view until the user drags the map or the train changes. */
  setFollowing(on: boolean, start: FollowStart = {}): void {
    if (on) this.camera.take("follow");
    else this.followEnded();
    this.follow.setFollowing(on, this.selectedFrame(), start);
  }

  /** Shows the followed train from behind, circling it, or north up; nothing while Follow is off. */
  setFollowView(view: FollowView): void {
    this.follow.setView(view);
  }

  /** Development probe: whether Follow is on and where it is heading (`FollowController.aim`). */
  get followAim(): { following: boolean; view: FollowView; zoom: number | null } {
    return { following: this.follow.isFollowing, ...this.follow.aim };
  }

  /**
   * Development probe: the layer a click at this point of the map would pick, within the picking radius, or null
   * over the bare map.
   */
  pickedLayerAt(x: number, y: number): string | null {
    const met = this.overlay?.pickObject({ x, y, radius: pickingRadius(this.phone.matches) });
    return met && met.index >= 0 ? (met.layer?.id ?? null) : null;
  }

  /** A Follow key pressed elsewhere on the page (`follow-keys.ts`); true when it was taken. */
  followKey(key: string): boolean {
    const taken = this.follow.key(key, this.selectedFrame() !== null, false);
    if (taken) this.options.onInteract();
    return taken;
  }

  /** Follow starts from the map itself (a turn gesture): the page hears of it. */
  private startFollow(start: FollowStart): void {
    this.setFollowing(true, start);
    this.options.onFollowRequest?.(true, start);
  }

  /** Follow is over and the train is still selected: the camera is the selection's again. */
  private followEnded(): void {
    if (this.camera.owner === "follow") this.camera.take("selection");
  }

  /** Who has the camera: nobody, the selected train, Follow, an open line or a shown journey. */
  get cameraOwner(): CameraOwner {
    return this.camera.owner;
  }

  setSelectionTilt(on: boolean): void {
    if (on === this.selectionTilt) return;
    this.selectionTilt = on;
    this.moment.tiltSwitched(on);
  }

  /** Whether the map starts to travel with a selected train the reader zoomed in on. */
  setAutoFollow(on: boolean): void {
    this.autoFollow = on;
  }

  /** The segment profile drawn over the selected train's route; null removes it. */
  setProfile(profile: ProfileOverlay | null): void {
    if (profile === this.profile) return;
    this.profile = profile;
    if (profile === null) this.profileHover = null;
    this.render();
  }

  /** Fits the camera to the route ahead of the selected train, as soon as the route is known. */
  showRoute(): void {
    this.moment.routeRequested();
    this.follow.showRoute(this.selectedFrame(), this.route);
  }

  setMapStyle(style: MapStyleKind): void {
    this.relief.setStyle(style);
    const theme = themeForStyle(style);
    if (theme !== this.theme) {
      this.theme = theme;
      this.client.setPalette(trainPalette(theme));
      this.render();
    }
  }

  setTerrain3d(on: boolean): void {
    this.relief.setTerrain3d(on);
  }

  setBuildings(on: boolean): void {
    this.look.update({ buildings: on });
  }

  /** The switchable map layers (rail network, stations, warnings, weather) drawn with the base map. */
  setOverlay(overlay: OverlayOf): void {
    this.look.setOverlay(overlay);
  }

  setGroundTargets(targets: GroundTargets | undefined): void {
    this.ground = targets;
  }

  /**
   * Deck layers of another view (the bands of the line view), drawn with the trains; null removes them. A layer
   * that answers the pointer handles its own click and hover and returns true, so no train is picked through it.
   */
  setGuestLayers(key: string, layers: GuestLayers | null): void {
    if (layers === null) this.guests.delete(key);
    else this.guests.set(key, layers);
    if (!this.render()) this.overlay?.setProps({ layers: this.guestLayers("under", "over") });
  }

  /** The base map leaves out its own names of places that begin with one of `names`; none gives them all back. */
  quietPlaces(names: readonly string[]): void {
    const held = this.look.current.quietPlaces;
    if (names.length === held.length && names.every((name, at) => name === held[at])) return;
    this.look.update({ quietPlaces: names.length === 0 ? NO_PLACES : [...names] });
  }

  /** The heights of the 3D relief as it is drawn now, its exaggeration included; null while the map is flat. */
  drawnGround(): ((lon: number, lat: number) => number | undefined) | null {
    const terrain = this.look.current.terrain3d ? this.map.terrain : null;
    return terrain ? (lon, lat) => terrain.getDrawnElevationForLngLat(new LngLat(lon, lat)) : null;
  }

  /** Calls back when the relief or the tiles it is drawn with may have changed; returns how to stop it. */
  onGroundChange(listener: () => void): () => void {
    const subscriptions = [
      this.map.on("terrain", listener),
      this.map.on("moveend", listener),
      this.map.on("sourcedata", (event) => {
        if (event.sourceId === TERRAIN_SOURCE_ID && event.tile) listener();
      }),
    ];
    return () => {
      for (const subscription of subscriptions) subscription.unsubscribe();
    };
  }

  /**
   * A view that turns and tilts the whole map (the line seen from its side): the camera eases there. Null turns the
   * map north up again and lays it flat, or back to the relief's own tilt, unless another view has the camera.
   */
  flyGuestCamera(camera: GuestCamera | null): void {
    this.guestFlights.fly(camera);
  }

  /**
   * A view that frames an area of the map north up, inside its own padding of the whole map: a journey, or a line
   * without a measured track.
   */
  fitGuestBounds(bounds: GuestBounds, fit: GuestFit, owner: GuestOwner = "journey"): void {
    this.guestFlights.fit(bounds, fit, owner);
  }

  /** The area a view framed is no longer shown. */
  leaveGuestFit(): void {
    this.guestFlights.leaveFit();
  }

  private guestLayers(...places: (keyof GuestLayers)[]): Layer[] {
    return places.flatMap((place) => [...this.guests.values()].flatMap((guest) => guest[place]));
  }

  setLabelLanguage(language: string): void {
    this.look.update({ labelLanguage: language });
  }

  focusLand(code: LandCode | null): Promise<void> {
    return focusLand(this.look, this.focusCamera, code);
  }

  get maplibre(): MapLibreMap {
    return this.map;
  }

  /** Development check (gerlinesCheck): the selected train's place and whether its cars are drawn. */
  checkSnapshot(): CheckSnapshot | null {
    return snapshotOf(this.selectedFrame(), this.latest?.cars);
  }

  /** Development probes of the live worker: continuity of the drawn frames and its counters. */
  continuity(
    action: "start" | "report" | "stop",
    sample?: number,
  ): Promise<ContinuityTotals | null> {
    return this.client.continuity(action, sample);
  }

  /** Starts, steers or ends the playback of a past hour. */
  playback(command: PlaybackCommand): void {
    this.client.playback(command);
  }

  /** Development probe: the trains of the latest frame by id and position, nearest to `near` first. */
  trainsNear(near: readonly [number, number], limit: number): ProbedTrain[] {
    return nearestTrains(this.latest?.groups ?? [], this.ids, near, limit);
  }

  /** Development probe: the selected train's route as last drawn, the passed part and the part ahead (XYZ). */
  drawnRoute(): { passed: number[]; ahead: number[] } | null {
    const route = this.routeShown;
    return route ? { passed: Array.from(route.passed), ahead: Array.from(route.ahead) } : null;
  }

  /** Development probe: every layer but the one named is drawn, for a picture without it; null draws all. */
  hideLayerForProbe(id: string | null): void {
    this.probeHiddenLayer = id;
    this.render();
  }

  /** Development probe: the badges of the last drawn frame. */
  badgesDrawn(): DrawnBadge[] {
    return this.badgesShown ? this.badges.drawn(this.ids) : [];
  }

  diagnostics(): Promise<LiveDiagnostics> {
    return this.client.diagnostics();
  }

  /** Development probe: the relief no longer waits for the tracks, so a settled map keeps its look. */
  get reliefSettled(): boolean {
    return this.look.reliefSettled;
  }

  setHiddenCategories(hidden: readonly CategoryKey[]): void {
    this.hiddenCategories = hidden;
    this.client.setHiddenCategories(this.heldBack());
  }

  private heldBack(): readonly CategoryKey[] {
    return this.introHidden.length === 0
      ? this.hiddenCategories
      : [...new Set([...this.hiddenCategories, ...this.introHidden])];
  }

  /** Before the first frame of the entrance: the camera stands back a little and the dots are not drawn yet. */
  introStart(zoomBack: number): void {
    this.trainFade = 0;
    this.introCamera = true;
    this.map.jumpTo({ zoom: this.map.getZoom() - zoomBack });
    this.introZoom = this.map.getZoom();
    this.map.once("movestart", (event) => {
      if (event.originalEvent) this.introCamera = false;
    });
  }

  /**
   * The first frame is there: the camera eases into the overview unless the visitor moved the map, or something placed
   * it elsewhere meanwhile (a jump of the page or of a test to a place).
   */
  introEase(ms: number): void {
    if (!this.introCamera) return;
    this.introCamera = false;
    if (Math.abs(this.map.getZoom() - this.introZoom) > INTRO_MOVED_ZOOM) return;
    const target = this.countryCamera(this.paddingFor(false));
    if (!target) return;
    this.overviewFit.heading();
    this.map.easeTo({ ...target, bearing: 0, duration: this.flightMs(ms), easing: easeOutDesign });
  }

  /** A step of the entrance: the categories still held back and the share of their opacity the dots show at. */
  setIntro(hidden: readonly CategoryKey[], fade: number): void {
    if (hidden.join() !== this.introHidden.join()) {
      this.introHidden = hidden;
      this.client.setHiddenCategories(this.heldBack());
    }
    this.trainFade = fade;
    if (this.latest) this.render();
  }

  /** The share of their opacity the trains keep while a journey is drawn; its own, by frame key, stay bright. */
  setTrainDim(share: number, bright: readonly number[] = []): void {
    this.trainDim = { share, bright };
    this.client.setTrainDim(share, bright);
  }

  setHiddenOperatorGroups(hidden: readonly OperatorGroup[]): void {
    this.hiddenOperatorGroups = hidden;
    this.client.setHiddenOperatorGroups(hidden);
  }

  setLabelMode(mode: LabelMode): void {
    this.labelMode = mode;
    if (mode === "off") {
      this.labels = [undefined, undefined];
      this.labelItemList = [];
    }
    this.client.setLabelMode(mode);
    this.render();
  }

  setColourMode(mode: ColourMode): void {
    this.colourMode = mode;
    this.client.setColourMode(mode);
  }

  zoomBy(delta: number): void {
    this.zoomRequested = true;
    if (this.follow.zoomBy(delta)) return;
    this.map.easeTo({ zoom: this.map.getZoom() + delta, duration: this.flightMs(300) });
  }

  /**
   * The compass: north up and flat; while Follow is on it switches between looking along the track and north up,
   * and from the circling view to north up.
   */
  resetNorth(): void {
    if (this.follow.toggleNorth()) return;
    const pitch = this.look.current.terrain3d ? TERRAIN_PITCH : 0;
    const closest = restZoom({ ...this.look.current, pitch }, MAX_ZOOM);
    this.map.easeTo({
      bearing: 0,
      pitch,
      zoom: Math.min(this.map.getZoom(), closest),
      duration: this.flightMs(300),
    });
  }

  /** The shown trains nearest the middle of the map and how many are in view, from the worker. */
  async nearestTrains(count: number): Promise<{ centre: Place; result: NearestTrains }> {
    const centre = this.map.getCenter();
    const container = this.map.getContainer();
    const width = container.clientWidth;
    const height = container.clientHeight;
    const corners: readonly (readonly [number, number])[] = [
      [0, 0],
      [width, 0],
      [width, height],
      [0, height],
    ];
    const result = await this.client.nearest({
      lon: centre.lng,
      lat: centre.lat,
      count,
      area: corners.map(([x, y]) => {
        const point = this.map.unproject([x, y]);
        return [point.lng, Math.max(-85, Math.min(85, point.lat))] as const;
      }),
    });
    return { centre: { lon: centre.lng, lat: centre.lat }, result };
  }

  dispose(): void {
    this.disposed = true;
    this.stopNamedPlaces();
    this.look.dispose();
    for (const type of INTERACTION_EVENTS) {
      this.options.container.removeEventListener(type, this.onUserInput);
    }
    this.options.container.removeEventListener("pointerdown", this.onPointerDown);
    this.options.container.removeEventListener("wheel", this.onFollowWheel, { capture: true });
    this.options.container.removeEventListener("dblclick", this.onFollowDoubleClick, {
      capture: true,
    });
    this.options.container.removeEventListener("keydown", this.onFollowKey, { capture: true });
    this.options.container.removeEventListener("mousedown", this.onOrbitDown, { capture: true });
    this.options.container.removeEventListener("contextmenu", this.onContextMenu, {
      capture: true,
    });
    this.options.container.removeEventListener("click", this.onOrbitClick, { capture: true });
    for (const type of TOUCH_EVENTS) {
      this.options.container.removeEventListener(type, this.onFingers, { capture: true });
    }
    this.dropOrbitListeners();
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerUp);
    window.removeEventListener("lostpointercapture", this.onCaptureLost);
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.reducedMotion.removeEventListener("change", this.onReducedMotion);
    this.stopWatchingPhone();
    this.softBounds.detach();
    cancelAnimationFrame(this.frameRequest);
    window.clearInterval(this.hoverTimer);
    this.map.off("render", this.onDrawn);
    this.cancelCarLoad?.();
    this.client.terminate();
    this.map.remove();
  }

  private readonly focusCamera = {
    fitGermany: () => this.fitView(GERMANY_BOUNDS),
    fitLand: (bounds: readonly [readonly [number, number], readonly [number, number]]) =>
      this.fitView(bounds as [[number, number], [number, number]]),
    alive: () => !this.disposed,
  };

  private fitView(bounds: [[number, number], [number, number]]): void {
    this.softBounds.endGesture();
    this.fits.fitView(bounds, this.paddingFor(false), this.flightMs(FOCUS_FLIGHT_MS));
  }

  private readonly fits = new TiltedFits({
    map: {
      getPitch: () => this.map.getPitch(),
      getMaxZoom: () => this.map.getMaxZoom(),
      getMinZoom: () => this.map.getMinZoom(),
      getVerticalFieldOfView: () => this.map.getVerticalFieldOfView(),
      getPadding: () => this.map.getPadding(),
      cameraForBounds: (bounds, options) => {
        const camera = this.map.cameraForBounds(
          bounds as LngLatBoundsLike,
          options as CameraForBoundsOptions,
        );
        return camera?.center === undefined || camera.zoom === undefined
          ? undefined
          : { center: LngLat.convert(camera.center), zoom: camera.zoom };
      },
      fitBounds: (bounds, options) =>
        this.map.fitBounds(bounds as LngLatBoundsLike, options as FitBoundsOptions),
      flyTo: (options) => this.map.flyTo(options as FlyToOptions),
    } satisfies FitMap,
    size: () => ({
      width: this.options.container.clientWidth,
      height: this.options.container.clientHeight,
    }),
    phone: () => this.phone.matches,
    restPitch: TERRAIN_PITCH,
  });

  /** Eases or jumps to the whole country inside `room`, the map's own padding kept. */
  private flyToCountry(room: ViewPadding, duration: number): void {
    this.fits.flyTo(GERMANY_BOUNDS, room, duration);
  }

  /** The centre and zoom that frame the whole country north up in `room`, the map's own padding kept. */
  private countryCamera(room: ViewPadding): FitCamera | undefined {
    return this.fits.camera(GERMANY_BOUNDS, room);
  }

  /**
   * Holds the overview with the left slot open and closed, so opening or closing never clamps it, and on the phone the
   * overview over the planner's sheet.
   */
  private hardBoundsForView(
    dockBefore: number | null = null,
  ): [[number, number], [number, number]] {
    const overview = [
      this.paddingFor(false, false),
      this.paddingFor(false, true, null),
      this.paddingFor(false, true, dockBefore),
    ]
      .map((padding) => this.hardBoundsFor(padding))
      .reduce(unionBounds, this.hardBoundsFor(this.paddingFor(false, true)));
    if (!this.phone.matches) return overview;
    const { clientWidth: width, clientHeight: height } = this.options.container;
    return unionBounds(overview, this.hardBoundsFor(planningPadding({ width, height })));
  }

  private hardBoundsFor(padding: ViewPadding): [[number, number], [number, number]] {
    const { clientWidth: width, clientHeight: height } = this.options.container;
    if (width === 0 || height === 0) {
      return hardBounds();
    }
    return hardBounds({ width, height, padding });
  }

  /**
   * The left slot opened or closed. Over the untouched national overview the view eases to the
   * padding of the new state, so a panel never covers western Germany; elsewhere it stays put.
   */
  setLeftSlot(open: boolean, panelOnly: boolean): void {
    this.slotEase.change({
      before: this.paddingFor(false, !open),
      after: this.paddingFor(false, open),
      refit: panelOnly || !open,
      selected: this.selectedId !== null,
    });
  }

  /** The time dock grew or shrank: the untouched national overview is fitted into the room above it. */
  setGrownDock(before: number | null, after: number | null): void {
    this.map.setMaxBounds(this.hardBoundsForView(before));
    this.slotEase.change({
      before: this.paddingFor(false, undefined, before),
      after: this.paddingFor(false, undefined, after),
      refit: true,
      selected: this.selectedId !== null,
    });
  }

  /**
   * A whole-country panel reached or left its half on the phone: the national overview the map last rested on eases
   * into the room between the search pill and the credit line, and back. The sheet has already moved when this is
   * told, so the overview is the one read when the map last settled. Where the room is too low the camera stays.
   */
  setPanelRoom(): void {
    if (!this.phone.matches || !this.overviewFit.atOverview()) return;
    if (!this.nobodyFramed()) return;
    const { clientWidth: width, clientHeight: height } = this.options.container;
    const room = this.paddingFor(false);
    if (countryRoom(room, { width, height }) < COUNTRY_ROOM_MIN) return;
    this.softBounds.endGesture();
    this.overviewFit.heading();
    this.flyToCountry(room, this.flightMs(FOCUS_FLIGHT_MS));
  }

  private readonly slotEase = new SlotEase({
    camera: () => ({ center: this.map.getCenter(), zoom: this.map.getZoom() }),
    target: (padding) => this.nationalPose(padding),
    fit: (padding, duration) => {
      this.overviewFit.heading();
      this.flyToCountry(padding, duration);
    },
    isMoving: () => this.map.isMoving(),
    onceIdle: (callback) => this.map.once("moveend", callback),
    endGesture: () => this.softBounds.endGesture(),
    duration: () => this.flightMs(FOCUS_FLIGHT_MS),
  });

  /** The centre and zoom that frame the whole country in the room `padding` leaves, undefined where there is none. */
  private nationalPose(padding: ViewPadding): CameraPose | undefined {
    const camera = this.countryCamera(padding);
    return camera === undefined
      ? undefined
      : { center: LngLat.convert(camera.center), zoom: camera.zoom };
  }

  private readonly overviewFit = new OverviewFit({
    camera: () => ({ center: this.map.getCenter(), zoom: this.map.getZoom() }),
    target: () => this.nationalPose(this.paddingFor(false)),
    free: () => this.nobodyFramed(),
    moving: () => this.map.isMoving(),
    refit: () => {
      const pose = this.nationalPose(this.paddingFor(false));
      if (pose) this.map.jumpTo(pose);
    },
  });

  /**
   * Nothing holds the camera: no line or journey, and no train either. A selected train the map does not draw
   * frames nothing, so the overview under its card is kept whole like any other.
   */
  private nobodyFramed(): boolean {
    if (this.camera.owner !== "free") return false;
    return this.selectedId === null || this.selectedFrame() === null;
  }

  /** The map shows the whole country as it opened, untouched; the address then keeps no camera of its own. */
  get atNationalOverview(): boolean {
    return this.overviewFit.atOverview();
  }

  /**
   * The room the shell leaves. Without `withSheet` it is the room of the national overview, which never gets less
   * height than the country needs (`countryPadding`): every fit of the country goes through here.
   */
  private paddingFor(withSheet: boolean, slotOpen?: boolean, dock?: number | null): ViewPadding {
    const { clientWidth, clientHeight } = this.options.container;
    const viewport =
      clientWidth > 0 && clientHeight > 0
        ? { width: clientWidth, height: clientHeight }
        : { width: window.innerWidth, height: window.innerHeight };
    const padding = viewPadding(this.phone.matches, withSheet, {
      ...viewport,
      leftSlotOpen: slotOpen ?? this.options.leftSlotOpen?.() ?? false,
      ...(dock === undefined ? {} : { dock }),
    });
    return withSheet ? padding : countryPadding(padding, viewport);
  }

  private selectedPosition(): LngLatLike | null {
    const selected = this.selectedId === null ? undefined : this.latest?.selected;
    return selected ? { lng: selected.lon, lat: selected.lat } : null;
  }

  private flightMs(ms: number): number {
    return this.reducedMotion.matches ? 0 : ms;
  }

  private attachOverlay(): void {
    if (this.disposed) {
      return;
    }
    this.overlay = new MapLibreOverlay({
      interleaved: true,
      layers: [],
      pickingRadius: pickingRadius(this.phone.matches),
      onClick: (info: PickInfo) => {
        if (this.turnPress(TURN_PICK_HOLD_MS) || this.hoverProfile(info, 0)) return;
        this.pick(info);
      },
      onHover: (info: PickInfo) => {
        this.lookedUnder(info);
        this.hoverProfile(info, HOVER_MOVE_PX);
      },
      getCursor: () => (this.map.dragPan.isActive() ? "" : this.hover.cursor),
    });
    this.map.addControl(this.overlay);
    this.map.on("render", this.onDrawn);
    this.hoverTimer = window.setInterval(this.lookAgain, REPICK_MS);
    this.startLive();
    this.client.setHiddenCategories(this.heldBack());
    this.client.setHiddenOperatorGroups(this.hiddenOperatorGroups);
    this.client.setTrainDim(this.trainDim.share, this.trainDim.bright);
    this.client.setColourMode(this.colourMode);
    this.client.setLabelMode(this.labelMode);
    this.options.onZoom(this.map.getZoom());
    this.frameRequest = requestAnimationFrame(this.loop);
  }

  /** Starts the live worker; one started before the map code arrived was taken over, and its packs let go, at construction. */
  private startLive(): void {
    if (this.startedEarly) return;
    this.client.startLive(trainPalette(this.theme), {
      ...liveConfigOf(
        window.location.search,
        overrideModeOf(window.location.search, import.meta.env.DEV),
      ),
      reducedMotion: this.reducedMotion.matches,
    });
  }

  private readonly onReducedMotion = (): void => {
    this.client.setReducedMotion(this.reducedMotion.matches);
  };

  private readonly onUserInput = (event: Event): void => {
    if (event instanceof KeyboardEvent && event.key === "Tab") {
      return;
    }
    this.pacer.wake(performance.now());
    this.options.onInteract();
  };

  /** A press that turns the view is not a press on the map: Follow goes on under it. */
  private readonly onPointerDown = (event: PointerEvent): void => {
    this.dragRelease.down(event);
    if (event.pointerType === "mouse" && this.turnsView(event)) return;
    if (event.pointerType === "touch" && this.fingersSteer) return;
    this.follow.pointerDown(event.pointerId);
  };

  /**
   * Two fingers on a followed train steer the camera around it: a pinch changes the distance, a twist turns the
   * view, both fingers up or down tilt it. From the second finger on MapLibre does not see the gesture, so it
   * neither zooms around the fingers nor pans when one of them stays down; its handlers forget the first finger. A
   * first finger that already dragged the map has ended Follow, and the gesture is MapLibre's as before.
   */
  private readonly onFingers = (event: TouchEvent): void => {
    const touches = this.touchesOnMap(event);
    if (event.type === "touchstart" && !this.follow.isFollowing) this.pinchBegins(touches);
    if (!this.fingersSteer) {
      const takes =
        event.type === "touchstart" &&
        touches.length >= 2 &&
        this.follow.isFollowing &&
        !this.reducedMotion.matches;
      if (!takes) return;
      this.fingersSteer = true;
      this.forgetTouch();
    }
    event.stopPropagation();
    if (event.cancelable) event.preventDefault();
    this.follow.releasePointers();
    const [a, b] = [touches[0], touches[1]];
    if (!(a && b)) this.fingers.end();
    else if (event.type === "touchmove" && this.fingers.active) {
      this.fingers.move({ x: a.clientX, y: a.clientY }, { x: b.clientX, y: b.clientY });
      this.zoomRequested = true;
    } else this.fingers.begin({ x: a.clientX, y: a.clientY }, { x: b.clientX, y: b.clientY });
    if (touches.length === 0) this.fingersSteer = false;
  };

  /** Two fingers go down around the selected train: the pinch that follows zooms in on it (`keepShift`). */
  private pinchBegins(touches: readonly Touch[]): void {
    const [a, b] = touches;
    const selected = this.selectedFrame();
    if (!(a && b && selected)) return;
    const box = this.options.container.getBoundingClientRect();
    const middle = {
      x: (a.clientX + b.clientX) / 2 - box.left,
      y: (a.clientY + b.clientY) / 2 - box.top,
    };
    this.wheelOnTrain = onTrain(this.map.project([selected.lon, selected.lat]), middle);
  }

  /** The fingers that went down on the map: one that rests on the sheet or a button steers nothing. */
  private touchesOnMap(event: TouchEvent): Touch[] {
    const { container } = this.options;
    return Array.from(event.touches).filter(
      (touch) => touch.target instanceof Node && container.contains(touch.target),
    );
  }

  /** MapLibre saw the first finger go down: its pan and pinch handlers start again without it. */
  private forgetTouch(): void {
    const { dragPan, touchZoomRotate } = this.map;
    dragPan.disable();
    dragPan.enable();
    touchZoomRotate.disable();
    touchZoomRotate.enable();
    touchZoomRotate.disableRotation();
    this.options.onInteract();
  }

  private readonly onPointerUp = (event: PointerEvent): void => {
    this.dragRelease.up(event);
    this.follow.pointerUp(event.pointerId);
  };

  private readonly onCaptureLost = (event: PointerEvent): void => {
    this.dragRelease.up(event);
  };

  /**
   * Whether a mouse press turns the view around the train: the right button or the left with Command or Ctrl,
   * while Follow is on, or with the selected train on screen, where the press starts Follow.
   */
  private turnsView(event: {
    readonly button: number;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
  }): boolean {
    return orbitTakes(event, {
      following: this.follow.isFollowing,
      reducedMotion: this.reducedMotion.matches,
      selectedInView: this.camera.owner === "selection" && this.selectedInView(),
    });
  }

  private selectedInView(): boolean {
    const selected = this.selectedFrame();
    if (!selected || this.moment.flightPending) return false;
    const point = this.map.project([selected.lon, selected.lat]);
    const { width, height } = this.viewportSize();
    return point.x >= 0 && point.y >= 0 && point.x <= width && point.y <= height;
  }

  /**
   * Starts a turn of the view. MapLibre never sees the press, so it neither pans nor ends Follow. With a selected
   * train on screen and Follow off, the press only waits: Follow starts once it has become a drag, where the camera
   * stands and without a dive, so a press that is let go where it was changes nothing.
   */
  private readonly onOrbitDown = (event: MouseEvent): void => {
    this.swallowClick = false;
    const orbit = this.turnsView(event);
    if (!(orbit || mapTurnTakes(event, { following: this.follow.isFollowing }))) return;
    event.stopPropagation();
    const sample = { x: event.clientX, y: event.clientY, t: event.timeStamp };
    this.drag = orbit ? this.orbit : this.mapTurn;
    if (orbit && this.follow.isFollowing) this.orbit.press(sample);
    else this.drag.arm(sample);
    window.addEventListener("mousemove", this.onOrbitMove);
    window.addEventListener("mouseup", this.onOrbitUp);
    this.options.onInteract();
  };

  /** A press that waited became a drag: Follow starts for it, unless the train is gone by now. */
  private beginOrbit(): boolean {
    if (this.follow.isFollowing) return true;
    if (this.selectedFrame() === null || this.camera.owner !== "selection") return false;
    this.startFollow({ view: "north", quiet: true });
    return true;
  }

  private readonly onOrbitMove = (event: MouseEvent): void => {
    if (event.buttons === 0) {
      this.drag.cancel();
      this.dropOrbitListeners();
      return;
    }
    this.drag.move({ x: event.clientX, y: event.clientY, t: event.timeStamp });
  };

  /**
   * The press for turning ends. Its click selects nothing after a press around the train, or after a turn of the map
   * that moved; a Command click on a free map that stayed where it was still selects.
   */
  private readonly onOrbitUp = (event: MouseEvent): void => {
    this.dropOrbitListeners();
    const { moved } = this.drag.release({ x: event.clientX, y: event.clientY, t: event.timeStamp });
    this.swallowClick = this.drag === this.orbit || moved;
    this.turnEndedAt = performance.now();
  };

  /** The map was turned by hand: the view is the reader's, as after a drag. */
  private turnedByHand(): void {
    this.overviewFit.left();
    this.options.onUserMove?.();
    if (!this.follow.isFollowing) this.signature.moved();
  }

  /** A turn of the view that lost its pointer (the tab was hidden under it) ends without a glide. */
  private dropOrbit(): void {
    this.drag.cancel();
    this.dropOrbitListeners();
  }

  private dropOrbitListeners(): void {
    window.removeEventListener("mousemove", this.onOrbitMove);
    window.removeEventListener("mouseup", this.onOrbitUp);
  }

  /**
   * No browser menu from the press that turns the view: some systems open it when the press begins, others a moment
   * after it ends. At any other time the menu is the reader's, also while Follow is on.
   */
  private readonly onContextMenu = (event: MouseEvent): void => {
    if (this.turnPress(MENU_HOLD_MS)) event.preventDefault();
  };

  /** A press for turning the view is down, or ended less than `holdMs` ago. */
  private turnPress(holdMs: number): boolean {
    const down = this.drag.active || this.drag.waiting;
    return down || performance.now() - this.turnEndedAt < holdMs;
  }

  /** The click that ends a press for turning the view selects and deselects nothing, whether it turned or not. */
  private readonly onOrbitClick = (event: MouseEvent): void => {
    if (!this.swallowClick) return;
    this.swallowClick = false;
    event.stopPropagation();
    event.preventDefault();
  };

  /**
   * While Follow is on, the wheel changes the distance to the train instead of zooming around the pointer, and with
   * Shift it turns the view. A wheel that zooms in on the selected train starts Follow by itself (`auto-follow.ts`).
   */
  private readonly onFollowWheel = (event: WheelEvent): void => {
    const turn = event.shiftKey && !event.ctrlKey;
    const taken = turn
      ? this.follow.turnBy(shiftWheelTurn(event), true)
      : this.follow.zoomBy(wheelZoom(event)) || this.wheelStartsFollow(event);
    if (!taken) return;
    event.preventDefault();
    event.stopPropagation();
    if (!turn) this.zoomRequested = true;
  };

  /**
   * The wheel zooms in on the selected train and aims at a close zoom: Follow starts now, north up and without a
   * dive, and takes the zoom the wheel was heading for. Waiting for the map to rest would lose a fast train, which
   * leaves the screen while the map eases in.
   */
  private wheelStartsFollow(event: WheelEvent): boolean {
    const step = mapWheelZoom(event);
    if (step === 0) return false;
    const zoom = this.map.getZoom();
    const aim = this.wheelAim.add(event.timeStamp, zoom, step, this.map.getMaxZoom());
    const began = this.wheelAim.began;
    if (step < 0 || !(began || aim >= AUTO_FOLLOW_ZOOM)) return false;
    const gate = this.autoFollowGate();
    const selected = this.selectedFrame();
    if (!(selected && autoFollowOpen(gate))) {
      if (began) this.wheelOnTrain = false;
      return false;
    }
    const box = this.options.container.getBoundingClientRect();
    const around = { x: event.clientX - box.left, y: event.clientY - box.top };
    const head = this.map.project([selected.lon, selected.lat]);
    if (began) this.wheelOnTrain = onTrain(head, around);
    const ready = wheelFollowReady({
      ...gate,
      zoom,
      aim,
      head,
      around,
      beganOnTrain: this.wheelOnTrain,
      view: { ...this.viewportSize(), padding: this.paddingNow() },
    });
    if (!ready) return false;
    this.startFollow({ view: "north", quiet: true, auto: true });
    this.follow.zoomBy(aim - zoom);
    return true;
  }

  private readonly onFollowDoubleClick = (event: MouseEvent): void => {
    if (!this.follow.zoomBy(event.shiftKey ? -1 : 1)) return;
    event.preventDefault();
    event.stopPropagation();
  };

  /** Keys on the map that steer Follow; the map's own pan and zoom keys do not also run. */
  private readonly onFollowKey = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (!this.follow.key(event.key, this.selectedFrame() !== null, event.shiftKey)) return;
    event.preventDefault();
    event.stopPropagation();
    this.options.onInteract();
  };

  private readonly onVisibility = (): void => {
    this.client.setHidden(document.hidden);
    if (document.hidden) this.dropOrbit();
  };

  /**
   * One animation frame. It asks for the next one first, so it runs before the map's own render of every frame:
   * the trains the client hands over here (`receiveFrame`) are drawn in this same frame, at the instant they were
   * made for.
   */
  private readonly loop = (frameTime: number): void => {
    this.frameRequest = requestAnimationFrame(this.loop);
    this.frameAt(frameTime);
  };

  private frameAt(frameTime: number): void {
    this.sendView();
    this.stepDeck();
    if (this.bridges.published !== this.bridgesDrawn) this.render();
    this.client.frame(frameTime, this.pacer.due(performance.now(), this.busy()));
  }

  /** The frame loop for a test that steps it by fixed frame times (`stepped-frames.ts`); null outside test builds. */
  steppedLoop(): SteppedLoop | null {
    if (!STEPPING_HOOKS) return null;
    return {
      map: this.map,
      worker: this.worker,
      hold: () => cancelAnimationFrame(this.frameRequest),
      frame: (time) => this.frameAt(time),
      release: () => {
        cancelAnimationFrame(this.frameRequest);
        this.frameRequest = requestAnimationFrame(this.loop);
      },
      selected: () => {
        const selected = this.selectedFrame();
        return selected ? { lon: selected.lon, lat: selected.lat } : null;
      },
    };
  }

  /** A frame of trains whose instant has come; `at` is that instant on the clock of the animation frames. */
  private receiveFrame(
    frame: Frame,
    path: Float32Array | undefined,
    heights: Float32Array | undefined,
    deck: DeckWindows | undefined,
    stops: SelectionStops | undefined,
    at: number,
  ): void {
    if (deck) this.measureDeck(deck);
    frame.groups.forEach((group, index) => {
      if (group.ids) {
        this.ids[index] = group.ids;
        this.labels[index] = group.labels;
        this.labelItemList = labelItems(this.labels);
      }
    });
    const accepted = acceptRoute(
      this.selectedId,
      frame.selected,
      { path, heights, stops },
      this.route,
    );
    this.route = accepted.route;
    if (accepted.report !== undefined) this.options.onRouteStops?.(accepted.report);
    this.latest = frame;
    this.moment.frame(frame.selected ?? null, this.route?.legKey);
    this.follow.frame(this.followed(frame), this.route, this.moment.flightPending, at);
    this.watchAutoFollow();
    this.keepSelectedInFrame();
    const draw =
      this.repaintAlways || this.repaintGate.shouldDraw(frame, this.gateView(), performance.now());
    if (draw && !this.render()) this.repaintGate.forget();
    this.pacer.answered(draw);
  }

  private busy(): boolean {
    return mapBusy({
      repaintAlways: this.repaintAlways,
      selected: this.selectedId !== null || this.follow.isFollowing,
      cars: this.latest?.cars !== undefined,
      moving: this.map.isMoving(),
      zoom: this.map.getZoom(),
      pitch: this.map.getPitch(),
    });
  }

  /**
   * A selected train the reader zoomed in on leaves the screen within seconds. Once the map has stood ready for a
   * moment (`auto-follow.ts`), Follow starts by itself, north up and without a dive: the map only starts to travel.
   */
  private watchAutoFollow(): void {
    if (!this.autoWatch.check(this.autoFollowDue(), performance.now())) return;
    this.startFollow({ view: "north", quiet: true, auto: true });
  }

  /**
   * A selected train that is about to run off the free map is brought back by a slow pan, with no zoom and no
   * turn (`keepShift`): from zoom 13 up to where Follow starts by itself, and closer in wherever Follow does not
   * start. A drag or a pan key hands the map to the reader until the selection changes.
   */
  private keepSelectedInFrame(): void {
    const now = performance.now();
    const dt = this.keptAt === null ? 0 : Math.min(0.1, (now - this.keptAt) / 1000);
    this.keptAt = null;
    if (!this.autoFollow || this.keepSuppressed || this.follow.isFollowing) return;
    if (this.camera.owner !== "selection") return;
    const selected = this.selectedFrame();
    if (selected === null) return;
    const shift = keepShift({
      ...this.autoFollowGate(),
      moving: this.map.isMoving(),
      zoom: this.map.getZoom(),
      head: this.map.project([selected.lon, selected.lat]),
      zoomedOnTrain: this.wheelOnTrain,
      view: { ...this.viewportSize(), padding: this.paddingNow() },
    });
    this.keptAt = now;
    if (shift === null) return;
    const pan = keepPan(shift, dt);
    if (pan.x === 0 && pan.y === 0) return;
    const centre = this.map.project(this.map.getCenter());
    this.map.jumpTo({ center: this.map.unproject([centre.x + pan.x, centre.y + pan.y]) });
  }

  /** What is known without looking at the map comes first, so a frame that cannot start Follow measures nothing. */
  private autoFollowDue(): boolean {
    if (!this.autoFollow || this.follow.isFollowing || this.camera.owner !== "selection")
      return false;
    const gate = this.autoFollowGate();
    const zoom = this.map.getZoom();
    if (!autoFollowOpen(gate) || zoom < AUTO_FOLLOW_ZOOM || this.map.isMoving()) return false;
    const selected = this.selectedFrame();
    if (selected === null) return false;
    return autoFollowReady({
      ...gate,
      moving: false,
      zoom,
      head: this.map.project([selected.lon, selected.lat]),
      view: { ...this.viewportSize(), padding: this.paddingNow() },
    });
  }

  private autoFollowGate(): AutoFollowGate {
    return {
      enabled: this.autoFollow,
      reducedMotion: this.reducedMotion.matches,
      following: this.follow.isFollowing,
      suppressed: this.follow.autoSuppressed,
      owner: this.camera.owner,
      flightPending: this.moment.flightPending,
      pointerDown: this.follow.pointerHeld || this.orbit.active || this.orbit.waiting,
    };
  }

  /**
   * The selected train as Follow frames it: its head, its length as drawn, and its track behind the head, on which
   * Follow picks the point the camera centres (`follow-framing.ts`).
   */
  private followed(frame: Frame): FollowSelected | null {
    const selected = this.selectedId === null ? null : (frame.selected ?? null);
    if (!(selected && this.follow.isFollowing)) return selected;
    const lengthM = selectedTrainLength(frame.cars?.fleet, selected);
    const route = this.route;
    if (lengthM <= 0 || route?.legKey !== selected.legKey) return { ...selected, lengthM };
    const behind = (metres: number) =>
      pointBehind(route.path, selected.vertex, selected.lon, selected.lat, metres);
    return { ...selected, lengthM, behind };
  }

  /** The closest zoom Follow goes to on the base map shown, for the way the selected train is drawn now. */
  private followCeiling(): number {
    const { style, terrain3d } = this.look.current;
    return followCeiling({ style, terrain3d, cars: this.checkSnapshot()?.cars === "drawn" });
  }

  /** The size of the map, measured once and again after a resize: Follow asks for it in every frame. */
  private viewportSize(): { width: number; height: number } {
    if (this.viewport) return this.viewport;
    const { clientWidth, clientHeight } = this.options.container;
    const size = {
      width: clientWidth || window.innerWidth,
      height: clientHeight || window.innerHeight,
    };
    if (clientWidth > 0 && clientHeight > 0) this.viewport = size;
    return size;
  }

  /**
   * The ground under a followed train drawn as cars: the track of its own matched shape for a stretch behind and
   * ahead (`ownTrackLayers`). Nothing in the selection colour lies on it: the route ahead is drawn over it.
   */
  private followGround(
    frame: Frame,
    selected: SelectedFrame | null | undefined,
    split: { readonly passed: Float32Array; readonly ahead: Float32Array } | undefined,
    carFade: number,
  ): Layer[] {
    if (!(selected && split && carFade > 0 && this.follow.isFollowing)) return [];
    const length = selectedTrainLength(frame.cars?.fleet, selected);
    const tail = tailOfPath(split.passed, length);
    if (tail.length < 6) return [];
    const { style, terrain3d } = this.look.current;
    if (style === "satellite" || terrain3d) return [];
    const palette = mapPalette(style);
    return ownTrackLayers(
      [tailOfPath(split.passed, length + OWN_TRACK_M), headOfPath(split.ahead, OWN_TRACK_M)],
      { rail: palette.railClose, bed: palette.railBed },
      carFade,
      isPitched(this.map.getPitch()),
    );
  }

  private gateView(): GateView {
    const center = this.map.getCenter();
    const zoom = this.map.getZoom();
    const canvas = this.map.getCanvas();
    const padding = this.map.getPadding();
    return {
      zoom,
      lng: center.lng,
      lat: center.lat,
      pitch: this.map.getPitch(),
      bearing: this.map.getBearing(),
      chevronPixels: chevronOpacity(zoom) > 0 ? chevronPixels(zoom) : 0,
      nearScale: this.nearRowScale(center.lat, zoom),
      width: canvas.clientWidth,
      height: canvas.clientHeight,
      padding: `${padding.top},${padding.right},${padding.bottom},${padding.left}`,
    };
  }

  /** How much finer the bottom row of a pitched view resolves the ground than the centre, terrain included. */
  private nearRowScale(latitude: number, zoom: number): number {
    if (this.map.getPitch() === 0) return 1;
    const { clientWidth: width, clientHeight: height } = this.map.getCanvas();
    const left = this.map.unproject([width / 2, height - 1]);
    const right = this.map.unproject([width / 2 + 1, height - 1]);
    const centre =
      (EARTH_CIRCUMFERENCE_M * Math.cos((latitude * Math.PI) / 180)) / (512 * 2 ** zoom);
    return nearScale(centre, left.distanceTo(right));
  }

  /**
   * Starts finding the stretches of the track windows that run high above the relief. Only the DEM
   * of the tile drawn at a place counts: until it loads the segment stays unmeasured and the next
   * idle measures it again. Segments off screen are skipped, and `stepDeck` spends a budget of
   * lookups per frame on the rest, so a new deck never stalls one frame.
   */
  private measureDeck(deck: DeckWindows | undefined = this.deckWindows): void {
    this.deckWindows = deck;
    this.deckRetry.settled();
    if (!deck || deck.counts.length === 0 || !this.look.current.terrain3d) {
      this.bridges.clear();
      return;
    }
    const bounds = this.map.getBounds();
    this.bridges.begin(deck, {
      west: bounds.getWest(),
      south: bounds.getSouth(),
      east: bounds.getEast(),
      north: bounds.getNorth(),
    });
    this.stepDeck();
  }

  private stepDeck(): void {
    if (!this.bridges.pending) return;
    this.bridges.step(
      (lon, lat) => this.map.terrain?.getDrawnElevationForLngLat(new LngLat(lon, lat), true),
      DECK_LOOKUPS_PER_FRAME,
    );
  }

  private selectedFrame(): SelectedFrame | null {
    return this.selectedId === null ? null : (this.latest?.selected ?? null);
  }

  private followMap(): FollowMap {
    return {
      jumpTo: (options) => this.map.jumpTo(options),
      easeTo: (options) => this.map.easeTo(options as EaseToOptions),
      setPadding: (padding) => this.map.setPadding(padding),
      cameraForBounds: (bounds, options) => this.map.cameraForBounds(bounds, options),
      isMoving: () => this.map.isMoving(),
      pose: () => {
        const centre = this.map.getCenter();
        return {
          lng: centre.lng,
          lat: centre.lat,
          zoom: this.map.getZoom(),
          bearing: this.map.getBearing(),
          pitch: this.map.getPitch(),
          padding: this.paddingNow(),
        };
      },
      ground: (lng, lat) => {
        const terrain = this.map.terrain;
        if (!terrain) return undefined;
        return terrain.getDrawnElevationForLngLat(new LngLat(lng, lat), true) ?? null;
      },
      holdHeight: (held) => this.map.setCenterClampedToGround(!held),
    };
  }

  private paddingNow(): ViewPadding {
    const padding = this.map.getPadding();
    return {
      top: padding.top ?? 0,
      bottom: padding.bottom ?? 0,
      left: padding.left ?? 0,
      right: padding.right ?? 0,
    };
  }

  private signatureMap(): SignatureMap {
    return {
      getCenter: () => this.map.getCenter(),
      getZoom: () => this.map.getZoom(),
      getPitch: () => this.map.getPitch(),
      getPadding: () => this.paddingNow(),
      jumpTo: (options) => this.map.jumpTo(options),
      easeTo: (options) => this.map.easeTo(options as EaseToOptions),
      flyTo: (options) => this.map.flyTo(options as FlyToOptions),
    };
  }

  private readonly onCameraChange = (): void => {
    this.cameraChanged = true;
  };

  /** The view the worker chooses and places cars for, sent when it changes; read again only after the camera moved. */
  private sendView(): void {
    const ready = this.cars.ready();
    const following = this.follow.isFollowing;
    const inputs = this.viewInputs;
    if (
      !this.cameraChanged &&
      inputs?.ready === ready &&
      inputs.following === following &&
      inputs.theme === this.theme
    ) {
      return;
    }
    this.cameraChanged = false;
    this.viewInputs = { ready, following, theme: this.theme };
    const zoom = this.map.getZoom();
    if (!this.carsRequested && zoom >= CAR_LOAD_ZOOM) {
      this.carsRequested = true;
      this.cancelCarLoad = loadWithRetry(
        () => this.cars.load(),
        (manifest) => this.client.setCarCatalog(manifest),
        (error, attempt, delayMs) =>
          warnCars(
            `train models failed to load (attempt ${attempt}), retrying in ${delayMs} ms`,
            error,
          ),
      );
    }
    const center = this.map.getCenter();
    const canvas = this.map.getCanvas();
    const metresPerPixel =
      (EARTH_CIRCUMFERENCE_M * Math.cos((center.lat * Math.PI) / 180)) / (512 * 2 ** zoom);
    const halfDiagonal = (Math.hypot(canvas.clientWidth, canvas.clientHeight) / 2) * metresPerPixel;
    const box = this.carCull ? this.map.getBounds() : undefined;
    const bounds = box && ([box.getWest(), box.getSouth(), box.getEast(), box.getNorth()] as const);
    const pitch = Math.round(this.map.getPitch());
    const key = `${zoom.toFixed(3)} ${center.lng.toFixed(6)} ${center.lat.toFixed(6)} ${pitch} ${halfDiagonal.toFixed(0)} ${this.theme} ${ready.length} ${following} ${bounds?.map((v) => v.toFixed(6)).join(" ")}`;
    if (key === this.viewSent) return;
    this.viewSent = key;
    this.client.setView({
      zoom,
      lon: center.lng,
      lat: center.lat,
      pitch,
      radiusM: this.carRadiusM ?? halfDiagonal * VIEW_MARGIN,
      fineRadiusM: halfDiagonal,
      ...(bounds ? { bounds } : {}),
      ready,
      selection: following ? [...FOLLOWED_ROOF_RGB] : hexToRgb(colorValue("primary", this.theme)),
    });
  }

  /** Pushes the latest frame into the layers; false when there is nothing to draw it with yet. */
  private render(): boolean {
    const frame = this.latest;
    if (!(frame && this.overlay)) {
      return false;
    }
    const { selected } = frame;
    const lift = this.look.current.terrain3d
      ? markerLiftM(this.map.getZoom(), this.map.getCenter().lat, Math.round(this.map.getPitch()))
      : 0;
    const split =
      selected && this.route?.legKey === selected.legKey
        ? this.splitter.split(
            this.route.path,
            this.route.heights,
            selected.vertex,
            selected.lon,
            selected.lat,
            selected.z,
            lift,
          )
        : undefined;
    const route = split && this.moment.drawn(split);
    const marked = selected && selected.id === this.selectedId ? selected : null;
    const carFade = selected ? this.markerFadeOf(frame, selected, lift) : 0;
    const labels = this.labelLayers(frame, selected?.id ?? null);
    this.routeShown = marked ? route : undefined;
    const layers = this.guestLayers("under")
      .concat(
        buildTrainLayers({
          groups: frame.groups,
          ids: this.ids,
          selected: marked,
          route: marked ? route : undefined,
          zoom: this.map.getZoom(),
          theme: this.theme,
          terrain: this.look.current.terrain3d,
          pitched: isPitched(this.map.getPitch()),
          deck: this.drawnBridges(lift),
          routeUnder: this.followGround(frame, selected, split, carFade),
          routeExtras: this.profileLayerList(selected, route !== undefined, lift),
          iconAtlas: this.atlas,
          carFade,
          fade: this.trainFade,
        }),
      )
      .concat(this.cars.layers(frame.cars, { outline: this.look.current.style === "satellite" }))
      .concat(labels.under)
      .concat(labels.top)
      .concat(this.guestLayers("over"));
    const hidden = this.probeHiddenLayer;
    this.overlay.setProps({
      layers: hidden ? layers.filter((layer) => layer.id !== hidden) : layers,
    });
    return true;
  }

  private drawnBridges(lift: number): ReturnType<BridgeDeck["data"]> {
    this.bridgesDrawn = this.bridges.published;
    return this.bridges.data(lift);
  }

  /** The opacity the selected train's chevron gives way by: its cars' share, less what the relief buries. */
  private markerFadeOf(frame: Frame, selected: SelectedFrame, lift: number): number {
    const zoom = this.map.getZoom();
    const lat = this.map.getCenter().lat;
    if (selectedMarkerFade(frame.cars, selected.id, zoom, lat) === 0) return 0;
    const terrain = this.map.terrain;
    const cover = selectedCover(
      terrain
        ? (lon, lat2) => terrain.getDrawnElevationForLngLat(new LngLat(lon, lat2), false)
        : undefined,
      selected,
      lift,
      this.look.current.terrain3d,
    );
    return selectedMarkerFade(frame.cars, selected.id, zoom, lat, cover);
  }

  /** Follows the pointer over a profile leg; false when the pick is not a profile leg. */
  private hoverProfile(info: PickInfo, minMovePx: number): boolean {
    const hover = this.profile === null ? null : profileHoverOf(info);
    const held = this.profileHover;
    if (hover === null && held === null) return false;
    if (
      hover !== null &&
      held !== null &&
      hover.leg === held.leg &&
      Math.hypot(hover.x - held.x, hover.y - held.y) < minMovePx
    ) {
      return true;
    }
    this.profileHover = hover;
    this.options.onProfileHover?.(hover);
    this.render();
    return hover !== null;
  }

  private profileLayerList(selected: SelectedFrame | null, drawn: boolean, lift: number): Layer[] {
    const route = this.route;
    if (!(this.profile && selected && drawn && route?.stops)) return [];
    const terrain = this.look.current.terrain3d;
    return this.profileLayers.build({
      overlay: this.profile,
      route: { path: route.path, heights: route.heights, stops: route.stops },
      lift,
      zoom: this.map.getZoom(),
      lat: this.map.getCenter().lat,
      theme: this.theme,
      terrain,
      pitched: terrain || this.map.getPitch() > CURTAIN_MIN_PITCH,
      vertex: selected.vertex,
      hover: this.profileHover?.leg ?? null,
    });
  }

  /** The ring and name of every main station named on screen, which the badges stand clear of. */
  private mainNameBoxes(zoom: number): ScreenBox[] {
    if (!this.map.getLayer(MAIN_STATION_NAMES_LAYER_ID)) return [];
    const names = this.map
      .queryRenderedFeatures({ layers: [MAIN_STATION_NAMES_LAYER_ID] })
      .flatMap((feature) => {
        const name = feature.properties?.name;
        if (feature.geometry.type !== "Point" || typeof name !== "string") return [];
        const [lon, lat] = feature.geometry.coordinates as [number, number];
        const at = this.map.project([lon, lat]);
        return [{ x: at.x, y: at.y, name }];
      });
    return stationNameBoxes(names, zoom, measureNameText);
  }

  /** The badges of the labelled trains under the place labels, and the selected train's own badge for the top group. */
  private labelLayers(
    frame: Frame,
    selectedId: string | null,
  ): { readonly under: Layer[]; readonly top: Layer[] } {
    const zoom = this.map.getZoom();
    this.badgesShown =
      this.labelMode !== "off" && zoom >= LABEL_MIN_ZOOM && badgeFontReady(() => this.render());
    if (!this.badgesShown) return { under: [], top: [] };
    const view = {
      zoom,
      theme: this.theme,
      markPx: chevronPixels(zoom) / 2,
      opacity: badgeOpacity(zoom, LABEL_MIN_ZOOM),
      reducedMotion: this.reducedMotion.matches,
    };
    const canvas = this.map.getCanvas();
    const selected = selectedItem(this.labelItemList, this.ids, selectedId);
    this.badges.frame(
      this.labelItemList,
      {
        groups: frame.groups,
        ids: this.ids,
        tops: trainTops(frame.cars),
        project: (lon, lat) => this.map.project([lon, lat]),
        screen: { width: canvas.clientWidth, height: canvas.clientHeight, now: performance.now() },
        selected,
        obstacles: () => this.mainNameBoxes(zoom),
      },
      view,
    );
    const under = this.map.getLayer(MAIN_STATION_NAMES_LAYER_ID)
      ? MAIN_STATION_NAMES_LAYER_ID
      : undefined;
    return {
      under: this.badges.layers(view, selected, under),
      top: this.badges.onTop(view, selected),
    };
  }

  /**
   * Keeps the cursor for what a look under the pointer met. Deck writes the cursor it is given in every frame
   * (`getCursor`), so the hand is never taken back between two moves of the pointer.
   */
  private lookedUnder(info: PickInfo): void {
    if (info.x === undefined || info.y === undefined || info.x < 0) {
      this.overTarget(info);
      this.hover.left();
      return;
    }
    this.hover.picked({ x: info.x, y: info.y }, this.overTarget(info), performance.now());
  }

  private readonly onDrawn = (): void => {
    this.hover.drew();
  };

  /** Looks under a resting pointer again once the map has drawn: a train may have arrived there or left. */
  private readonly lookAgain = (): void => {
    const place = this.hover.place;
    if (!(place && this.overlay && this.hover.due(performance.now()))) return;
    if (this.map.dragPan.isActive()) return;
    const met = this.overlay.pickObject({
      x: place.x,
      y: place.y,
      radius: pickingRadius(this.phone.matches),
    });
    this.lookedUnder(met ?? { index: -1, x: place.x, y: place.y });
  };

  private overTarget(info: PickInfo): boolean {
    const train = info.index >= 0 && drawnAlpha(info.layer, info.index) !== 0;
    const away = train || info.x === undefined || info.y === undefined || info.x < 0;
    const ground = this.ground?.hover(away ? null : { x: info.x ?? 0, y: info.y ?? 0 }) ?? false;
    return train || ground;
  }

  /** The train a pick on a train layer met, undefined where it met none or one drawn at opacity 0. */
  private pickedTrainId(info: PickInfo): string | undefined {
    if (info.index < 0 || drawnAlpha(info.layer, info.index) === 0) return undefined;
    const group = info.layer?.id.endsWith("night") ? 1 : 0;
    return (drawnIds(info.layer) ?? this.ids[group])?.[info.index];
  }

  private pick(info: PickInfo): void {
    const badge = this.badges.picked(info.layer?.id, info.object);
    if (badge?.kind === "train") {
      this.options.onSelect(this.ids[badge.group]?.[badge.index] ?? null);
      return;
    }
    if (badge?.kind === "chip") {
      this.map.easeTo({
        center: [badge.lon, badge.lat],
        zoom: Math.min(this.map.getMaxZoom(), this.map.getZoom() + CHIP_ZOOM_STEP),
        duration: this.flightMs(CHIP_ZOOM_MS),
      });
      return;
    }
    const carKey = pickedCarKey(this.latest?.cars, info.layer?.id ?? "", info.index);
    if (carKey !== undefined) {
      this.options.onSelect(liveTrainId(carKey));
      return;
    }
    const id = this.pickedTrainId(info);
    if (id === undefined && this.ground?.click(info.x ?? 0, info.y ?? 0)) return;
    if (id === undefined && this.follow.isFollowing) return;
    this.options.onSelect(id ?? null);
  }
}
