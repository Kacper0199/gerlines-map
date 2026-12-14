import { type CameraPose, cameraMatches } from "./slot-ease.ts";

export type { CameraPose };

export interface OverviewFitHost {
  camera(): CameraPose;
  /** The camera that frames the whole country in the room the shell leaves now, undefined where there is none. */
  target(): CameraPose | undefined;
  /** Nobody owns the camera: no train, line or journey placed it. */
  free(): boolean;
  /** A flight, an ease or a gesture is under way. */
  moving(): boolean;
  /** Frames the whole country again, without a flight. */
  refit(): void;
}

/**
 * Keeps the untouched national overview whole when the window changes size, as a tablet turning from landscape to
 * portrait does: the camera that framed the country in the old window is framed again in the new one. Whether the
 * map showed the overview is read when it settles, since the resize itself has already changed the room.
 */
export class OverviewFit {
  private overview = false;

  /** An ease of the map's own is on its way to the overview: the entrance, or a panel that opened or closed. */
  private toward = false;

  private readonly host: OverviewFitHost;

  constructor(host: OverviewFitHost) {
    this.host = host;
  }

  settled(): void {
    this.toward = false;
    const target = this.host.free() ? this.host.target() : undefined;
    this.overview = target !== undefined && cameraMatches(this.host.camera(), target);
  }

  /** A hand on the map (drag, wheel, pinch, keys): the view is no longer the untouched overview. */
  left(): void {
    this.overview = false;
    this.toward = false;
  }

  /** The map starts an ease of its own to the overview. */
  heading(): void {
    this.toward = true;
  }

  /**
   * Refits a map resting on the overview, or one easing there on its own (the new window has another overview); a
   * flight elsewhere or a gesture under way keeps its own course.
   */
  resized(): void {
    if (!this.host.free()) return;
    if (this.toward || (this.overview && !this.host.moving())) this.host.refit();
  }

  atOverview(): boolean {
    return this.overview;
  }
}
