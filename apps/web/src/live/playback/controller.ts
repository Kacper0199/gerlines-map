import type { LiveConfig, PlaybackCommand } from "../../motion/protocol.ts";
import type { ChainChanges } from "../chain.ts";
import type { LiveEnvironment } from "../live-runtime.ts";
import { playbackBaseOf } from "./base.ts";
import {
  PlaybackDriver,
  type PlaybackHost,
  type PlaybackSink,
  type PlaybackState,
} from "./driver.ts";
import { PackChecker } from "./pack-check.ts";
import type { WindowIndex } from "./window-index.ts";

const FADE_MS = 160;

/** What the controller needs of the runtime around it. */
export interface PlaybackContext {
  readonly environment: Pick<LiveEnvironment, "now" | "fetch" | "post">;
  config(): LiveConfig | undefined;
  hasTrains(): boolean;
  /** The live shape store knows the shape has no pack: the same absent list live mode reads. */
  packKnownMissing(epoch: number, shapeId: string | number): boolean;
  /** The shape epoch of the pack sets the last live head named, null when it named none. */
  livePackEpoch(): number | null;
  /** Hands the parts of a window's pack set to the shape store; resolves with how many parts were read. */
  loadSet(epoch: number, parts: readonly (() => Promise<Uint8Array | null>)[]): Promise<number>;
  /** Frames to apply at their own times. */
  enqueue(steps: readonly ChainChanges[]): void;
  /** Drops every train and queued frame, and the live chain with them. */
  clearTrains(): void;
  setSpeed(speed: number): void;
  setOpacity(opacity: number): void;
  /** Live polling stops (the playback has the screen). */
  pauseLive(): void;
  /** Live polling starts again from a fresh chain. */
  resumeLive(): void;
  /** Fresh trains (a fleet without fades for reduced motion, the normal one otherwise). */
  freshTrains(noFades: boolean): void;
  counted(bytes: number): void;
}

/** Runs the playback of a past hour beside the live source in the worker, one at a time. */
export class PlaybackController {
  private readonly context: PlaybackContext;
  private driver: PlaybackDriver | undefined;
  private noFades = false;
  private readonly packs: PackChecker;
  /** Windows whose pack set is being read now, by start and revision, with whether the set is there. */
  private readonly setsLoading = new Map<string, Promise<boolean>>();

  constructor(context: PlaybackContext) {
    this.context = context;
    this.packs = new PackChecker(
      (url, init) => context.environment.fetch(url, init),
      () => context.config()?.baseUrl ?? "",
      () => context.environment.now(),
    );
  }

  /** A playback owns the screen: from the command to start until Back to live has begun. */
  get active(): boolean {
    return this.driver !== undefined && !this.driver.isLeaving;
  }

  /** The driver still has work, also while the live trains fade back in. */
  get engaged(): boolean {
    return this.driver !== undefined;
  }

  /** Plan seconds per wall second of the running playback, null when none runs. */
  speed(): number | null {
    return this.driver && !this.driver.isLeaving ? this.driver.snapshot().speed : null;
  }

  /** The virtual clock while the trains on screen are the playback's (from its first swap to the swap back), else null. */
  position(wallMs?: number): number | null {
    if (!this.driver?.ownsClock) return null;
    return wallMs === undefined ? this.driver.position : this.driver.positionAt(wallMs);
  }

  /** The playback's clock owns the time and is stopped. */
  standing(): boolean {
    return this.driver?.ownsClock === true && this.driver.standing;
  }

  handle(command: PlaybackCommand): void {
    const driver = this.driver;
    switch (command.action) {
      case "start":
        this.start(command.at, command.speed, command.playing);
        break;
      case "play":
        driver?.play();
        break;
      case "pause":
        driver?.pause();
        break;
      case "speed":
        driver?.setSpeed(command.speed);
        break;
      case "seek":
        driver?.seek(command.at);
        break;
      case "stop":
        this.stop();
        break;
    }
  }

  tick(): void {
    const driver = this.driver;
    if (!driver) return;
    driver.tick();
    if (driver.done) {
      driver.close();
      this.driver = undefined;
    }
  }

  frameApplied(reloaded: boolean): void {
    this.driver?.frameApplied(reloaded);
  }

  setHidden(hidden: boolean): void {
    this.driver?.setHidden(hidden);
  }

  private start(at: number, speed: number, playing: boolean): void {
    if (this.driver && !this.driver.isLeaving) {
      this.driver.seek(at);
      this.driver.setSpeed(speed);
      if (playing) this.driver.play();
      else this.driver.pause();
      return;
    }
    this.driver?.close();
    const config = this.context.config();
    this.noFades = config?.reducedMotion === true;
    const fromTrains = this.context.hasTrains();
    this.context.pauseLive();
    if (this.noFades) this.context.freshTrains(true);
    this.driver = new PlaybackDriver(
      { host: this.host(), sink: this.sink(), fadeMs: this.noFades ? 0 : FADE_MS },
      at,
      speed,
      playing,
      fromTrains && !this.noFades,
    );
  }

  private stop(): void {
    if (!this.driver || this.driver.isLeaving) return;
    this.driver.leave();
    this.context.environment.post({ type: "playback", state: null }, []);
  }

  private base(): string {
    return playbackBaseOf(this.context.config()?.baseUrl ?? "");
  }

  private host(): PlaybackHost {
    const { environment } = this.context;
    return {
      now: () => environment.now(),
      json: async (path) => {
        const response = await environment.fetch(`${this.base()}/${path}`);
        const body: unknown = await response.json().catch(() => null);
        return { status: response.status, body };
      },
      object: async (start, revision, path) => {
        const response = await environment.fetch(`${this.base()}/w/${start}/${revision}/${path}`);
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(`${path}: ${response.status}`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        this.context.counted(bytes.length);
        return bytes;
      },
      packExists: (epoch, shapeId) => this.packs.exists(epoch, shapeId),
      packKnownMissing: (epoch, shapeId) => this.context.packKnownMissing(epoch, shapeId),
      livePackEpoch: () => this.context.livePackEpoch(),
      loadShapes: (index) => this.loadShapes(index),
    };
  }

  /**
   * Reads a window's pack set every time the window is opened: the parts are immutable, so a
   * second read comes from the browser's cache, and the store skips what it holds and takes back
   * what it dropped since (an hour visited again would else ask for one pack per shape). One read
   * of a window runs at a time. The answer is whether the set is there: true as soon as its first
   * part is read (the store asks for the second), else when the read ends.
   */
  private loadShapes(index: WindowIndex): Promise<boolean> {
    const key = `${index.start}/${index.revision}`;
    const count = index.setParts;
    if (count === undefined) return Promise.resolve(false);
    const running = this.setsLoading.get(key);
    if (running) return running;
    const { environment } = this.context;
    const base = this.base();
    const there = new Promise<boolean>((resolve) => {
      const parts = Array.from({ length: count }, (_, part) => async () => {
        if (part > 0) resolve(true);
        const response = await environment.fetch(
          `${base}/w/${index.start}/${index.revision}/s/${part}.bin`,
        );
        if (response.status === 404) return null;
        if (!response.ok) throw new Error(`set part ${part}: ${response.status}`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        this.context.counted(bytes.length);
        return bytes;
      });
      void this.context
        .loadSet(index.shapeEpoch, parts)
        .then(
          (read) => resolve(read > 0),
          () => resolve(false),
        )
        .finally(() => this.setsLoading.delete(key));
    });
    this.setsLoading.set(key, there);
    return there;
  }

  private sink(): PlaybackSink {
    const { environment } = this.context;
    return {
      enqueue: (steps) => this.context.enqueue(steps),
      clear: () => this.context.clearTrains(),
      setSpeed: (speed) => this.context.setSpeed(speed),
      setOpacity: (opacity) => this.context.setOpacity(opacity),
      publish: (state: PlaybackState) => {
        if (this.active) environment.post({ type: "playback", state }, []);
      },
      leave: () => {
        if (this.noFades) this.context.freshTrains(false);
        this.noFades = false;
        this.context.resumeLive();
      },
    };
  }
}
