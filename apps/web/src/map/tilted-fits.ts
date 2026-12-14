import { isPitched } from "../signature/camera-plan.ts";
import { boxPoints, cameraForPoints, type FitBounds, type FitCamera } from "./pitched-fit.ts";
import { besideMapButtons, fitPaddingWithin, type ViewPadding } from "./view-padding.ts";

type PaddingLike = number | Partial<ViewPadding>;
type Centre = readonly [number, number] | { readonly lng: number; readonly lat: number };

/** The part of the MapLibre map the fits read and move. */
export interface FitMap {
  getPitch(): number;
  getMaxZoom(): number;
  getMinZoom(): number;
  getVerticalFieldOfView(): number;
  getPadding(): PaddingLike;
  cameraForBounds(
    bounds: FitBounds,
    options: Record<string, unknown>,
  ): { center?: Centre; zoom?: number } | undefined;
  fitBounds(bounds: FitBounds, options: Record<string, unknown>): unknown;
  flyTo(options: Record<string, unknown>): unknown;
}

export interface TiltedFitsDeps {
  readonly map: FitMap;
  readonly size: () => { readonly width: number; readonly height: number };
  readonly phone: () => boolean;
  /** The pitch the map rests at on the relief: a guest's fit there states no pitch and ends at it. */
  readonly restPitch: number;
}

/** Guest fit options as GuestFlights gives them: the whole padding, a pitch only where the map lies flat. */
export interface GuestFitOptions extends Record<string, unknown> {
  readonly padding?: PaddingLike;
  readonly pitch?: number;
  readonly maxZoom?: number;
  readonly absolutePadding?: boolean;
}

export function asPadding(padding: PaddingLike): ViewPadding {
  if (typeof padding === "number") {
    return { top: padding, bottom: padding, left: padding, right: padding };
  }
  return {
    top: padding.top ?? 0,
    bottom: padding.bottom ?? 0,
    left: padding.left ?? 0,
    right: padding.right ?? 0,
  };
}

function pairOf(centre: Centre): [number, number] {
  return "lng" in centre ? [centre.lng, centre.lat] : [centre[0], centre[1]];
}

/**
 * The fits of the train map. On a tilted map each frames its box as the tilted camera draws it (cameraForPoints);
 * a flat map keeps MapLibre's own fit, which sees the box from straight above.
 */
export class TiltedFits {
  private readonly deps: TiltedFitsDeps;

  constructor(deps: TiltedFitsDeps) {
    this.deps = deps;
  }

  /**
   * The camera that frames `bounds` north up inside `room` at `pitch` (the pitch the move ends at), the map's own
   * padding standing at `principal` then. Undefined on a flat map. On the phone the room clears the map buttons.
   */
  tilted(
    bounds: FitBounds,
    room: ViewPadding,
    principal: ViewPadding,
    pitch = this.deps.map.getPitch(),
    maxZoom = this.deps.map.getMaxZoom(),
  ): FitCamera | undefined {
    if (!isPitched(pitch)) return undefined;
    const { map } = this.deps;
    const { width, height } = this.deps.size();
    return cameraForPoints(
      boxPoints(bounds),
      { width, height, pitch, bearing: 0, principal, fovDeg: map.getVerticalFieldOfView() },
      {
        room: this.deps.phone() ? besideMapButtons(room) : room,
        maxZoom,
        minZoom: map.getMinZoom(),
      },
    );
  }

  /** Flies to `bounds` inside `padding`, which becomes the map's own padding. */
  fitView(bounds: FitBounds, padding: ViewPadding, duration: number): void {
    const tilted = this.tilted(bounds, padding, padding);
    if (tilted) {
      this.deps.map.flyTo({ ...tilted, bearing: 0, padding, duration });
      return;
    }
    this.deps.map.fitBounds(bounds, { padding, absolutePadding: true, duration });
  }

  /** A guest's fit, which states its whole padding: framed at the pitch it ends at, the relief's where it names none. */
  fitGuest(bounds: FitBounds, options: GuestFitOptions): void {
    const padding = asPadding(options.padding ?? 0);
    const pitch = options.pitch ?? this.deps.restPitch;
    const tilted = this.tilted(bounds, padding, padding, pitch, options.maxZoom);
    if (!tilted) {
      this.deps.map.fitBounds(bounds, options);
      return;
    }
    const { absolutePadding: _absolute, maxZoom: _maxZoom, ...move } = options;
    this.deps.map.flyTo({ ...move, ...tilted, bearing: 0, pitch, padding });
  }

  /** Eases or jumps to `bounds` inside `room`, the map's own padding kept. */
  flyTo(bounds: FitBounds, room: ViewPadding, duration: number): void {
    const { map } = this.deps;
    const tilted = this.tilted(bounds, room, asPadding(map.getPadding()));
    if (tilted) {
      map.flyTo({ ...tilted, bearing: 0, duration });
      return;
    }
    map.fitBounds(bounds, { padding: this.within(room), duration });
  }

  /** The centre and zoom that frame `bounds` north up in `room`, the map's own padding kept. */
  camera(bounds: FitBounds, room: ViewPadding): FitCamera | undefined {
    const { map } = this.deps;
    const tilted = this.tilted(bounds, room, asPadding(map.getPadding()));
    if (tilted) return tilted;
    const camera = map.cameraForBounds(bounds, { padding: this.within(room) });
    if (camera?.center === undefined || camera.zoom === undefined) return undefined;
    return { center: pairOf(camera.center), zoom: camera.zoom };
  }

  private within(room: ViewPadding): ViewPadding {
    return fitPaddingWithin(room, asPadding(this.deps.map.getPadding()));
  }
}
