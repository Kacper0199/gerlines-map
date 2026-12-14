import type { WorkerRequest } from "../motion/protocol.ts";
import type { WorkerLike } from "../motion/worker-client.ts";

/** Frames in a row the map may refuse to draw before it asks the worker for fewer. */
export const SLOW_AFTER_REFUSED = 8;
/** The interval between frames asked for while the map is slow: about 8 a second. */
export const SLOW_FRAME_MS = 125;
/** How long the map asks on every animation frame after a hand on it or a change to what the worker draws. */
export const AWAKE_MS = 1_000;
const FAST_AFTER_DRAWN = 2;
/** At zoom 10 a train at 300 km/h crosses about 1.7 CSS pixels a second; closer in, every frame counts. */
const PACED_BELOW_ZOOM = 10;

/** Whether the view may ask for fewer frames: flat and far enough out that a slow step stays under a pixel. */
export function mayPace(zoom: number, pitch: number): boolean {
  return zoom < PACED_BELOW_ZOOM && pitch === 0;
}

export interface MapActivity {
  readonly repaintAlways: boolean;
  readonly selected: boolean;
  readonly cars: boolean;
  readonly moving: boolean;
  readonly zoom: number;
  readonly pitch: number;
}

/** Every animation frame asks: every frame drawn, a train selected or drawn as cars, a moving camera, a close or tilted view. */
export function mapBusy(activity: MapActivity): boolean {
  return (
    activity.repaintAlways ||
    activity.selected ||
    activity.cars ||
    activity.moving ||
    !mayPace(activity.zoom, activity.pitch)
  );
}

/**
 * Decides on each animation frame whether to ask the worker for a frame of trains. While the repaint gate keeps
 * refusing frames (trains move less than half a pixel, as at national zoom), evaluating 60 frames a second costs the
 * worker and the main thread for nothing, so the map asks about 8 times a second. Two drawn frames in a row mean the
 * trains move visibly again, and a busy map (camera moving, a train selected, cars drawn, woken in the last second)
 * asks on every animation frame.
 */
export class FramePacer {
  private refused = 0;
  private drawnInRow = 0;
  private slow = false;
  private askedAt = Number.NEGATIVE_INFINITY;
  private wokenAt = Number.NEGATIVE_INFINITY;

  due(now: number, busy: boolean): boolean {
    if (busy || now - this.wokenAt < AWAKE_MS) {
      this.slow = false;
      this.refused = 0;
      this.drawnInRow = 0;
    }
    if (this.slow && now - this.askedAt < SLOW_FRAME_MS) return false;
    this.askedAt = now;
    return true;
  }

  /** The map drew the frame it got (true) or the gate refused it (false). */
  answered(drawn: boolean): void {
    if (drawn) {
      this.refused = 0;
      this.drawnInRow++;
      if (this.drawnInRow >= FAST_AFTER_DRAWN) this.slow = false;
      return;
    }
    this.drawnInRow = 0;
    this.refused++;
    if (this.refused >= SLOW_AFTER_REFUSED) this.slow = true;
  }

  wake(now: number): void {
    this.wokenAt = now;
  }
}

const QUIET: ReadonlySet<WorkerRequest["type"]> = new Set([
  "tick",
  "diagnostics",
  "continuity",
  "nearest",
  "visibility",
]);

/** The worker, calling `wake` before every instruction that changes what it draws (all but ticks and questions). */
export function wakingWorker(worker: WorkerLike, wake: () => void): WorkerLike {
  return {
    postMessage(message) {
      if (!QUIET.has(message.type)) wake();
      worker.postMessage(message);
    },
    addEventListener: (type, listener) => worker.addEventListener(type, listener),
    terminate: () => worker.terminate(),
  };
}
