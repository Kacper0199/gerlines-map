import type { Map as MapLibreMap } from "maplibre-gl";
import type { SteppedClockMessage, SteppedClockReply } from "../live/stepped-clock.ts";

export interface SteppedWorker {
  postMessage(message: SteppedClockMessage): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
}

/** The map's frame loop as `TrainMap.steppedLoop` hands it over. */
export interface SteppedLoop {
  readonly map: Pick<
    MapLibreMap,
    | "getCenter"
    | "getCenterElevation"
    | "getCenterClampedToGround"
    | "getZoom"
    | "getBearing"
    | "getPitch"
  >;
  readonly worker: SteppedWorker;
  /** Stops the animation frame loop. */
  hold(): void;
  /** Runs one frame of the loop with this time stamp (ms, the time base of `requestAnimationFrame`). */
  frame(time: number): void;
  /** Starts the animation frame loop again. */
  release(): void;
  /** The selected train as the latest frame handed it to the renderer. */
  selected(): { lon: number; lat: number } | null;
}

/** What one stepped frame hands to the renderer: the camera and the selected train. */
export interface SteppedPicture {
  /** The frame's time stamp, ms. */
  readonly time: number;
  readonly lng: number;
  readonly lat: number;
  readonly elevation: number;
  readonly clamped: boolean;
  readonly zoom: number;
  readonly bearing: number;
  readonly pitch: number;
  readonly train: { readonly lon: number; readonly lat: number } | null;
}

const MAX_FRAMES = 2000;
const MAX_FRAME_MS = 1000;

/**
 * Steps the map's motion by fixed frame times instead of the display's: the animation frame loop stops, the worker's
 * clock is pinned and moved on by the frame time, and each frame runs once the worker has answered every tick asked
 * for before it. Every run of the same steps so draws the same frames, however slow the renderer is.
 */
export class SteppedFrames {
  private held = false;
  private running = false;
  private time = 0;
  private nextId = 1;
  private readonly waiting = new Map<number, () => void>();
  private readonly loop: SteppedLoop;
  private readonly now: () => number;
  private readonly wait: (ms: number) => Promise<void>;

  constructor(
    loop: SteppedLoop,
    now: () => number = () => performance.now(),
    wait: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => globalThis.setTimeout(resolve, ms)),
  ) {
    this.loop = loop;
    this.now = now;
    this.wait = wait;
    loop.worker.addEventListener("message", this.onMessage);
  }

  get holding(): boolean {
    return this.held;
  }

  /** Runs `count` frames `ms` apart and returns what each handed to the renderer. */
  async frames(count: number, ms: number): Promise<SteppedPicture[]> {
    if (!(Number.isInteger(count) && count >= 1 && count <= MAX_FRAMES)) {
      throw new RangeError(`frames must be a whole number from 1 to ${MAX_FRAMES}, got ${count}`);
    }
    if (!(Number.isFinite(ms) && ms > 0 && ms <= MAX_FRAME_MS)) {
      throw new RangeError(`a frame lasts more than 0 and at most ${MAX_FRAME_MS} ms, got ${ms}`);
    }
    if (this.running)
      throw new Error("frames are already being stepped: wait for that call to end");
    this.running = true;
    try {
      return await this.step(count, ms);
    } finally {
      this.running = false;
    }
  }

  private async step(count: number, ms: number): Promise<SteppedPicture[]> {
    if (!this.held) {
      this.loop.hold();
      this.held = true;
      this.time = this.now();
      await this.send(0);
    }
    const pictures: SteppedPicture[] = [];
    for (let frame = 0; frame < count; frame += 1) {
      this.time += ms;
      await this.notAhead();
      void this.send(ms);
      this.loop.frame(this.time);
      pictures.push(this.picture());
      await this.send(0);
    }
    return pictures;
  }

  /** Lets the worker's clock run with the wall again and starts the animation frame loop. */
  async release(): Promise<void> {
    if (this.running) throw new Error("frames are being stepped: release once that call has ended");
    if (!this.held) return;
    this.held = false;
    await this.send(null);
    this.loop.release();
  }

  dispose(): void {
    this.loop.worker.removeEventListener("message", this.onMessage);
    for (const done of this.waiting.values()) done();
    this.waiting.clear();
  }

  /**
   * A step never runs ahead of the display's clock. The map shows its frames in the order it asked for them, each once
   * its instant has come: a frame asked for at a stamp ahead of the display would hold back every later one once the
   * display's beat takes over again, and the frames asked for on that beat before the hold would do the same to the
   * steps if the steps ran behind it.
   */
  private async notAhead(): Promise<void> {
    const ahead = this.time - this.now();
    if (ahead > 0) await this.wait(ahead);
  }

  private picture(): SteppedPicture {
    const { map } = this.loop;
    const centre = map.getCenter();
    return {
      time: this.time,
      lng: centre.lng,
      lat: centre.lat,
      elevation: map.getCenterElevation(),
      clamped: map.getCenterClampedToGround(),
      zoom: map.getZoom(),
      bearing: map.getBearing(),
      pitch: map.getPitch(),
      train: this.loop.selected(),
    };
  }

  private send(advance: number | null): Promise<void> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.loop.worker.postMessage({ type: "stepped-clock", id, advance });
    });
  }

  private readonly onMessage = (event: MessageEvent): void => {
    const data = event.data as Partial<SteppedClockReply> | null;
    if (data?.type !== "stepped-clock" || typeof data.id !== "number") return;
    const done = this.waiting.get(data.id);
    this.waiting.delete(data.id);
    done?.();
  };
}

export interface SteppingProbe {
  frames(count: number, ms: number): Promise<SteppedPicture[]>;
  release(): Promise<void>;
}

/** Puts `gerlinesStep` on the window for the end-to-end suite; the function returned takes it away. */
export function installSteppedFrames(loop: SteppedLoop): () => void {
  const stepped = new SteppedFrames(loop);
  const probe: SteppingProbe = {
    frames: (count, ms) => stepped.frames(count, ms),
    release: () => stepped.release(),
  };
  Object.assign(window, { gerlinesStep: probe });
  return () => {
    stepped.dispose();
    Reflect.deleteProperty(window, "gerlinesStep");
  };
}
