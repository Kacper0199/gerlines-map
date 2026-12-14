import type { LineTrips } from "@gerlines/schema/line-runs";
import { easeOutDesign } from "../../map/easing.ts";
import type { GuestBounds } from "../../map/guest-camera.ts";
import { metresPerPixel } from "../../map/terrain/elevation.ts";
import type { GuestCamera, GuestFit, GuestLayers } from "../../map/train-map.ts";
import type { ThemeName } from "../../theme/tokens.ts";
import type { LineCamera } from "../camera.ts";
import type { WorldClock } from "../clock.ts";
import { runningAt, secondsOfDay } from "../marey.ts";
import { type LineHover, NO_HOVER } from "../store.ts";
import type { LonLat, Track } from "../track.ts";
import {
  LineLayers,
  lineWallPx,
  runLabel,
  screenLength,
  WALL_MIN_SECTION_PX,
  WALL_PX,
} from "./line-layers.ts";
import { type DrawnGround, LineRelief } from "./line-relief.ts";
import {
  clearRunChips,
  type FreeSpan,
  type LineScene,
  type NamedStop,
  nameBoxes,
  namedOnScreen,
  type PlacedTrain,
  placeNamesOf,
  placeTrains,
  sectionAt,
} from "./line-scene.ts";

const GUEST_KEY = "line";
const TRAIN_STEP_MS = 1000;
/** The walls rise this long when a line opens and when its measure or direction changes. */
export const RISE_MS = 420;
/** Terrain tiles arrive in bursts: the heights are read once, this long after the first of them. */
export const GROUND_PAUSE_MS = 150;
/** Under this pitch the walls would shrink to nothing; they keep the height of a view tilted this far. */
const MIN_PITCH_SINE = 0.42;
const DEGREES = Math.PI / 180;

/** The part of the train map the line view draws through. */
export interface LineMapTarget {
  readonly maplibre: {
    getZoom(): number;
    getPitch(): number;
    getCenter(): { lat: number };
    project(position: [number, number]): { x: number; y: number };
    on(type: "move", listener: () => void): unknown;
    off(type: "move", listener: () => void): unknown;
  };
  setGuestLayers(key: string, layers: GuestLayers | null): void;
  /** Reads the heights of the 3D relief as drawn; null on a flat map. */
  drawnGround(): DrawnGround | null;
  /** Calls back when those heights may have changed; returns how to stop it. */
  onGroundChange(listener: () => void): () => void;
  flyGuestCamera(camera: GuestCamera | null): void;
  fitGuestBounds(bounds: GuestBounds, fit: GuestFit, owner: "line"): void;
  /** The base map leaves out its own names of places that begin with one of these; none gives them all back. */
  quietPlaces?(names: readonly string[]): void;
}

export interface LineMapState {
  readonly scene: LineScene | null;
  /** The measured track the runs are placed on and the length their distances were measured on. */
  readonly axis: { readonly track: Track; readonly lengthM: number } | null;
  readonly trips: LineTrips | null;
  readonly theme: ThemeName;
  readonly hover: LineHover;
  /** The figures of the line are still loading. */
  readonly loading?: boolean;
}

export interface LineMapDeps {
  readonly clock: WorldClock;
  readonly onHover: (hover: LineHover) => void;
  readonly onPickRun: (id: string) => void;
  readonly frame?: (callback: () => void) => number;
  readonly cancelFrame?: (id: number) => void;
  /** Milliseconds that only grow, for the rise of the walls. */
  readonly now?: () => number;
  /** True when the reader asked for less motion: the walls then stand at once. */
  readonly reducedMotion?: () => boolean;
  /** Screen height of a full wall; `WALL_PX` when not given. */
  readonly wallPx?: () => number;
  /** The part of the screen the map has to itself, which the names of the stops stay inside. */
  readonly freeSpan?: () => FreeSpan;
}

function sameNames(a: readonly NamedStop[], b: readonly NamedStop[]): boolean {
  return (
    a.length === b.length &&
    a.every((named, i) => named.stop === b[i]?.stop && named.shiftPx === b[i]?.shiftPx)
  );
}

/** How far the walls have risen `elapsedMs` after their bands changed: from the ground to their height, easing out. */
export function wallRise(elapsedMs: number): number {
  return easeOutDesign(Math.max(0, Math.min(1, elapsedMs / RISE_MS)));
}

/** Metres a full wall is tall so that it stands `WALL_PX` high on screen at this zoom and pitch. */
export function wallMetres(
  zoom: number,
  latitude: number,
  pitch: number,
  wallPx: number = WALL_PX,
): number {
  const sine = Math.max(MIN_PITCH_SINE, Math.sin(pitch * DEGREES));
  return (wallPx * metresPerPixel(zoom, latitude)) / sine;
}

/** The line's camera for the train map: its centre is already placed so the line lands in the free map area. */
export function guestCameraOf(camera: LineCamera): GuestCamera {
  return {
    center: camera.center,
    zoom: camera.zoom,
    bearing: camera.bearing,
    pitch: camera.pitch,
    offset: [0, 0],
  };
}

/**
 * Draws one line on the train map: the bands, the stops and the runs under way, redrawn when the camera moves (the
 * walls keep their height on screen) and once a second (the runs move with the map's clock).
 */
export class LineMapController {
  private readonly layers = new LineLayers();
  private readonly relief = new LineRelief();
  private groundVersion = 0;
  private groundTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly stopGround: () => void;
  private state: LineMapState = {
    scene: null,
    axis: null,
    trips: null,
    theme: "dark",
    hover: NO_HOVER,
  };
  private pending = 0;
  private readonly timer: ReturnType<typeof setInterval>;
  private disposed = false;
  private readonly frame: (callback: () => void) => number;
  private readonly cancelFrame: (id: number) => void;
  private readonly map: LineMapTarget;
  private readonly deps: LineMapDeps;
  private readonly now: () => number;
  private risingSince = Number.NEGATIVE_INFINITY;
  private placed:
    | {
        axis: LineMapState["axis"];
        trips: LineTrips;
        second: number;
        ground: number;
        trains: PlacedTrain[];
      }
    | undefined;
  private named: NamedStop[] = [];
  private quietFor: LineScene["stops"] | null = null;
  private chips: readonly string[] = [];
  private shownKey = "";
  private shownWalls: ReadonlySet<number> = new Set();

  constructor(map: LineMapTarget, deps: LineMapDeps) {
    this.map = map;
    this.deps = deps;
    this.now = deps.now ?? (() => performance.now());
    this.frame = deps.frame ?? ((callback) => requestAnimationFrame(callback));
    this.cancelFrame = deps.cancelFrame ?? ((id) => cancelAnimationFrame(id));
    map.maplibre.on("move", this.schedule);
    this.stopGround = map.onGroundChange(() => {
      this.groundTimer ??= setTimeout(() => {
        this.groundTimer = undefined;
        this.groundVersion++;
        this.schedule();
      }, GROUND_PAUSE_MS);
    });
    this.timer = setInterval(this.schedule, TRAIN_STEP_MS);
  }

  set(next: Partial<LineMapState>): void {
    const bandsChanged = next.scene !== undefined && next.scene !== this.state.scene;
    this.state = { ...this.state, ...next };
    if (bandsChanged && next.scene && !this.deps.reducedMotion?.()) this.risingSince = this.now();
    this.schedule();
  }

  fly(camera: GuestCamera): void {
    this.map.flyGuestCamera(camera);
  }

  /** A line without a measured track is not turned or tilted: its stops are framed north up and flat. */
  fit(bounds: GuestBounds, fit: GuestFit): void {
    this.map.fitGuestBounds(bounds, fit, "line");
  }

  /**
   * The runs under way now, placed on the measured track; empty without one. They are placed once a second of the
   * map's clock: the frames of a camera move in between draw the same array.
   */
  trains(): PlacedTrain[] {
    const { axis, trips } = this.state;
    const now = this.deps.clock.read();
    if (!axis || !trips || now === null) return [];
    const second = Math.floor(secondsOfDay(trips, now));
    const placed = this.placed;
    const ground = this.groundVersion;
    if (
      placed?.axis === axis &&
      placed.trips === trips &&
      placed.second === second &&
      placed.ground === ground
    ) {
      return placed.trains;
    }
    const trains = placeTrains(
      axis.track,
      axis.lengthM,
      runningAt(trips, second),
      this.map.drawnGround(),
    );
    this.placed = { axis, trips, second, ground, trains };
    return trains;
  }

  private chipsOf(
    trains: readonly PlacedTrain[],
    run: string | null,
    named: readonly NamedStop[],
  ): readonly string[] {
    const view = this.map.maplibre;
    const project = ([lon, lat]: LonLat) => view.project([lon, lat]);
    const stopsAt = (this.state.trips?.axis ?? []).map((stop) => stop.distanceM ?? 0);
    const chips = clearRunChips(
      trains,
      project,
      (train) => runLabel(train, train.id === run),
      run,
      {
        sectionOf: (train) => sectionAt(stopsAt, train.distanceM),
        blocked: nameBoxes(named, project),
      },
    );
    if (chips.length !== this.chips.length || chips.some((id, i) => id !== this.chips[i])) {
      this.chips = chips;
    }
    return this.chips;
  }

  /** The sections long enough on screen to stand a wall; the same set while it holds the same sections. */
  private wallsOf(scene: LineScene): ReadonlySet<number> {
    const view = this.map.maplibre;
    const project = ([lon, lat]: readonly [number, number]) => view.project([lon, lat]);
    const shown = scene.walls
      .filter(
        (wall) =>
          screenLength(
            wall.foot.map(([lon, lat]) => [lon, lat] as const),
            project,
          ) >= WALL_MIN_SECTION_PX,
      )
      .map((wall) => wall.index);
    const key = shown.join(",");
    if (key !== this.shownKey) {
      this.shownKey = key;
      this.shownWalls = new Set(shown);
    }
    return this.shownWalls;
  }

  private namesOf(scene: LineScene): NamedStop[] {
    const view = this.map.maplibre;
    const named = namedOnScreen(
      scene.stops,
      ([lon, lat]) => view.project([lon, lat]),
      this.deps.freeSpan?.(),
    );
    if (!sameNames(named, this.named)) this.named = named;
    return this.named;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.timer);
    clearTimeout(this.groundTimer);
    this.stopGround();
    if (this.pending !== 0) this.cancelFrame(this.pending);
    this.map.maplibre.off("move", this.schedule);
    this.deps.onHover(NO_HOVER);
    this.map.setGuestLayers(GUEST_KEY, null);
    this.quiet(null);
    this.map.flyGuestCamera(null);
  }

  /** The line writes the names of its stops itself: the base map leaves its own names of those places out meanwhile. */
  private quiet(stops: LineScene["stops"] | null): void {
    if (stops === this.quietFor) return;
    this.quietFor = stops;
    this.map.quietPlaces?.(stops === null ? [] : placeNamesOf(stops.map((stop) => stop.name)));
  }

  private readonly schedule = (): void => {
    if (this.disposed || this.pending !== 0) return;
    this.pending = this.frame(() => {
      this.pending = 0;
      this.draw();
    });
  };

  private draw(): void {
    if (this.disposed) return;
    const { scene: flat, theme, hover } = this.state;
    this.quiet(flat?.stops ?? null);
    if (!flat) {
      this.map.setGuestLayers(GUEST_KEY, null);
      return;
    }
    const view = this.map.maplibre;
    const zoom = view.getZoom();
    const latitude = view.getCenter().lat;
    const metresPerPx = metresPerPixel(zoom, latitude);
    const scene = this.relief.of(flat, this.map.drawnGround(), metresPerPx, this.groundVersion);
    const trains = this.trains();
    const named = this.namesOf(scene);
    const elapsed = this.now() - this.risingSince;
    if (elapsed < RISE_MS) this.schedule();
    this.map.setGuestLayers(
      GUEST_KEY,
      this.layers.build({
        scene,
        trains,
        named,
        loading: this.state.loading ?? false,
        chips: this.chipsOf(trains, hover.run, named),
        shownWalls: this.wallsOf(scene),
        theme,
        hover,
        wallM:
          wallMetres(
            zoom,
            latitude,
            view.getPitch(),
            lineWallPx(
              screenLength(
                scene.stops.map((stop) => stop.position),
                ([lon, lat]) => view.project([lon, lat]),
              ),
              this.deps.wallPx?.() ?? WALL_PX,
            ),
          ) * wallRise(elapsed),
        metresPerPx,
        onHover: this.deps.onHover,
        onPickRun: this.deps.onPickRun,
      }),
    );
  }
}
