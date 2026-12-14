import { FOLLOW_PITCH, TILT_MAX_PITCH } from "../map/camera-constants.ts";
import type { CameraLimit, CameraOwnership } from "../map/camera-owner.ts";
import { easeOutDesign } from "../map/easing.ts";
import { TERRAIN_PITCH } from "../map/terrain/relief-control.ts";
import type { ViewPadding } from "../map/view-padding.ts";
import {
  atTarget,
  type CameraState,
  chaseFraming,
  chasePadding,
  metresPerPixel,
  planSelection,
} from "./camera-plan.ts";

const RELEASE_MS = 600;
/** The way back to the view the map had before the selection, or out to the zoom a moved map is left at. */
const RETURN_MS = 900;
/** A map the reader moved while a train was selected is left no closer than this when the selection ends. */
export const LEAVE_MAX_ZOOM = 15;
/** The name the selection holds the pitch limit under. */
export const TILT_HOLD = "selection";
/** How far the route draw reaches, in screen diagonals at the end of the flight (a tilted view sees further than flat). */
const REACH_DIAGONALS = 1.5;
const SAME_ZOOM = 0.01;
const SAME_PLACE_DEG = 1e-7;

type CameraOptions = Record<string, unknown>;

/** The part of the MapLibre map the selection camera moves. */
export interface SignatureMap {
  getCenter(): { lng: number; lat: number };
  getZoom(): number;
  getPitch(): number;
  getPadding(): ViewPadding;
  jumpTo(options: CameraOptions): unknown;
  easeTo(options: CameraOptions): unknown;
  flyTo(options: CameraOptions): unknown;
}

export interface SelectionCameraDeps {
  readonly map: SignatureMap;
  /** Who has the camera: a selection takes it with its flight and gives it up when it ends. */
  readonly owner: Pick<CameraOwnership, "take" | "leave" | "guest">;
  /** The keeper of the map's pitch limit, which a selection holds up for as long as it holds the tilt. */
  readonly pitchLimit: Pick<CameraLimit, "hold" | "drop">;
  readonly viewport: () => { width: number; height: number };
  /** The padding that keeps the selected train clear of the card and the live bar. */
  readonly padding: () => ViewPadding;
  readonly reducedMotion: () => boolean;
  /** Whether a selection tilts the map (the user's switch). */
  readonly tilt: () => boolean;
  readonly terrain3d: () => boolean;
  readonly endGesture: () => void;
  /** Dips the map to a lower opacity and back, after a cut. */
  readonly fade: () => void;
  readonly now: () => number;
  readonly maxZoom: number;
}

export interface Flight {
  readonly startedAt: number;
  readonly durationMs: number;
  /** Metres from the train the route draw covers: what the screen shows at the end of the flight. */
  readonly reachMetres: number;
}

export interface SelectedPlace {
  readonly lon: number;
  readonly lat: number;
  readonly bearing: number;
}

/** Where the map stood before a selection took the camera. */
interface RestView {
  readonly lng: number;
  readonly lat: number;
  readonly zoom: number;
  readonly padding: ViewPadding;
}

/**
 * The camera of the signature moment: a click on a train flies and tilts the map to it, and closing the card
 * brings the map back to the view it had before, flat. A map the reader moved meanwhile stays where they put it and
 * only stands back from street level. Dark, Light and Satellite are flat styles whose pitch limit is 0, so the
 * selection holds the limit up for as long as it holds the tilt, and the keeper of the limit lets it fall once the
 * map is flat; Terrain 3D keeps the tilt it had. Anything the user does with the map (drag, wheel, keys, another
 * selection) replaces the move under way, which is MapLibre's own behaviour. A line or a journey that took the
 * camera meanwhile keeps it: the way out of a selection then moves nothing.
 */
export class SelectionCamera {
  private readonly deps: SelectionCameraDeps;
  private held = false;
  private before: RestView | undefined;
  private handMoved = false;
  private returning: { readonly to: RestView; readonly until: number } | undefined;

  constructor(deps: SelectionCameraDeps) {
    this.deps = deps;
  }

  /** Whether a selection holds the map tilted, so a style change must not flatten it. */
  get holdsTilt(): boolean {
    return this.held;
  }

  go(selected: SelectedPlace): Flight {
    const { map, viewport } = this.deps;
    const tilt = this.deps.tilt();
    this.deps.owner.take("selection");
    if (tilt) this.holdTilt();
    const centre = map.getCenter();
    const from: CameraState = {
      lng: centre.lng,
      lat: centre.lat,
      zoom: map.getZoom(),
      pitch: map.getPitch(),
    };
    const startedAt = this.deps.now();
    this.remember(from, startedAt);
    const size = viewport();
    const target = { lng: selected.lon, lat: selected.lat };
    const planned = planSelection(from, target, size, {
      reducedMotion: this.deps.reducedMotion(),
      tilt,
      maxZoom: this.deps.maxZoom,
    });
    const plan = tilt ? planned : { ...planned, pitch: this.restingPitch() };
    const padding = chasePadding(this.deps.padding(), selected.bearing, plan.pitch, size.height);
    const camera = {
      center: [selected.lon, selected.lat],
      zoom: plan.zoom,
      pitch: plan.pitch,
      bearing: 0,
      padding,
    };
    this.deps.endGesture();
    if (plan.mode === "cut") {
      map.jumpTo(camera);
      if (!atTarget(from, target, plan)) this.deps.fade();
    } else {
      const move = { ...camera, duration: plan.durationMs, easing: easeOutDesign };
      if (plan.mode === "fly") {
        map.flyTo({ ...move, curve: plan.curve, minZoom: plan.minZoom });
      } else {
        map.easeTo(move);
      }
    }
    const diagonal = Math.hypot(size.width, size.height);
    return {
      startedAt,
      durationMs: plan.durationMs,
      reachMetres: diagonal * metresPerPixel(plan.zoom, selected.lat) * REACH_DIAGONALS,
    };
  }

  /** The reader moved the map by hand (a drag, a zoom, a pan key): the view is theirs and is not taken back. */
  moved(): void {
    this.returning = undefined;
    if (this.before !== undefined) this.handMoved = true;
  }

  /**
   * The selection ended: the camera is given up. An untouched map returns to the view it had before the selection;
   * a map the reader moved stays there, flat and no closer than `LEAVE_MAX_ZOOM` or the zoom it had before. The pitch is the one the map rests
   * at, flat except on the relief. A camera another view took meanwhile stays as that view put it.
   */
  release(): void {
    const mine = this.deps.owner.leave("selection", "follow");
    const before = this.before;
    const moved = this.handMoved;
    this.before = undefined;
    this.handMoved = false;
    this.rest(mine, mine ? this.wayOut(before, moved) : {});
  }

  /** The tilt was switched off while the selection goes on. */
  flatten(): void {
    this.rest(!this.deps.owner.guest, {});
  }

  /**
   * The pitch Follow settles at, or undefined when the tilt is off and the view does not ask for it whatever the
   * switch says (`always`: a camera that circles the train). Takes hold of the tilt.
   */
  holdFollowPitch(always = false): number | undefined {
    if (!(always || this.deps.tilt())) return undefined;
    this.holdTilt();
    return FOLLOW_PITCH;
  }

  /** The pitch Route fits the route at: a plan view, except on the tilted relief. */
  routePitch(): number | undefined {
    return this.deps.terrain3d() ? undefined : 0;
  }

  /**
   * The padding Follow keeps the train at. Looking along the track, the train sits low in the free area with the
   * track ahead above it; north up, the card padding takes the chase offset of the heading.
   */
  followPadding(bearing: number, headingUp: boolean): ViewPadding {
    const pitch = this.deps.tilt() ? FOLLOW_PITCH : this.deps.map.getPitch();
    const { height } = this.deps.viewport();
    return headingUp
      ? chaseFraming(this.deps.padding(), pitch, height)
      : chasePadding(this.deps.padding(), bearing, pitch, height);
  }

  /**
   * Keeps the view of before the first selection across a change of train, and across a selection made while the
   * map was still on its way back to it.
   */
  private remember(from: CameraState, now: number): void {
    if (this.before !== undefined) return;
    const returning = this.returning;
    this.returning = undefined;
    this.before =
      returning !== undefined && now < returning.until
        ? returning.to
        : { lng: from.lng, lat: from.lat, zoom: from.zoom, padding: this.deps.map.getPadding() };
  }

  private wayOut(before: RestView | undefined, moved: boolean): CameraOptions {
    const { map } = this.deps;
    if (before === undefined) return {};
    if (moved) {
      const closest = Math.max(LEAVE_MAX_ZOOM, before.zoom);
      return map.getZoom() > closest + SAME_ZOOM ? { zoom: closest } : {};
    }
    const centre = map.getCenter();
    const there =
      Math.abs(centre.lng - before.lng) < SAME_PLACE_DEG &&
      Math.abs(centre.lat - before.lat) < SAME_PLACE_DEG &&
      Math.abs(map.getZoom() - before.zoom) < SAME_ZOOM;
    if (there) return {};
    this.returning = { to: before, until: this.deps.now() + RETURN_MS };
    return { center: [before.lng, before.lat], zoom: before.zoom, padding: before.padding };
  }

  private holdTilt(): void {
    this.held = true;
    this.deps.pitchLimit.hold(TILT_HOLD, TILT_MAX_PITCH);
  }

  /** Lays the map to rest, with `to` as the rest of the move, and gives the pitch limit back. */
  private rest(move: boolean, to: CameraOptions): void {
    const held = this.held;
    this.held = false;
    const { map } = this.deps;
    const pitch = this.restingPitch();
    const leaves = Object.keys(to).length > 0;
    const tilted = held && Math.abs(map.getPitch() - pitch) > 0.5;
    if (move && (leaves || tilted)) {
      const camera = { ...to, pitch, bearing: 0 };
      if (this.deps.reducedMotion()) map.jumpTo(camera);
      else {
        map.easeTo({
          ...camera,
          duration: leaves ? RETURN_MS : RELEASE_MS,
          easing: easeOutDesign,
          ...(leaves ? { essential: true } : {}),
        });
      }
    }
    if (held) this.deps.pitchLimit.drop(TILT_HOLD);
  }

  private restingPitch(): number {
    return this.deps.terrain3d() ? TERRAIN_PITCH : 0;
  }
}
