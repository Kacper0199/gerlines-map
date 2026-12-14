import type { PlaybackState } from "../live/playback/driver.ts";
import type { DeckWindows } from "../map/terrain/deck-windows.ts";
import type { ColourMode } from "../modes/colour-mode.ts";
import type { LabelMode } from "../modes/label-mode.ts";
import type { OperatorGroup } from "../modes/operator-groups.ts";
import type { CategoryKey } from "./categories.ts";
import type { Frame, Palette } from "./frame.ts";
import { FrameSchedule } from "./frame-schedule.ts";
import type {
  CarViewInput,
  ContinuityTotals,
  DataStatus,
  FrameMessage,
  LiveConfig,
  LiveDiagnostics,
  LiveSelectionInfo,
  NearestRequest,
  NearestTrains,
  PlaybackCommand,
  SelectionStops,
  WorkerMessage,
  WorkerRequest,
} from "./protocol.ts";

export interface WorkerLike {
  postMessage(message: WorkerRequest): void;
  addEventListener(type: "message", listener: (event: MessageEvent<WorkerMessage>) => void): void;
  terminate(): void;
}

export interface MotionHandlers {
  /**
   * A frame of trains to show now, called inside `MotionClient.frame`. `at` is the instant of the animation frame
   * that shows it, in the milliseconds of that frame's time stamp, on the display's even beat.
   */
  readonly onFrame: (
    frame: Frame,
    selectionPath: Float32Array | undefined,
    selectionHeights: Float32Array | undefined,
    deck: DeckWindows | undefined,
    selectionStops: SelectionStops | undefined,
    at: number,
  ) => void;
  readonly onStatus: (status: DataStatus) => void;
  readonly onLiveSelection?: (info: LiveSelectionInfo | null) => void;
  readonly onSelectionDrawn?: (drawn: boolean, key: number) => void;
  readonly onPlayback?: (state: PlaybackState | null) => void;
}

export interface MotionClient {
  startLive(palette: Palette, config: LiveConfig): void;
  /** Continuity of the frames this worker evaluates; the map draws a subset of them, at most half a pixel apart (`stop` ends the measurement). */
  continuity(
    action: "start" | "report" | "stop",
    sample?: number,
  ): Promise<ContinuityTotals | null>;
  diagnostics(): Promise<LiveDiagnostics>;
  /**
   * One animation frame, with the time stamp `requestAnimationFrame` gave it: when `wanted`, asks the worker for the
   * trains at the instant of a frame a little ahead (`FrameSchedule`), then hands `onFrame` the frame whose instant
   * has come, so every train is drawn where it is when its picture appears.
   */
  frame(frameTimeMs: number, wanted: boolean): void;
  select(id: string | null): void;
  setPalette(palette: Palette): void;
  setHiddenCategories(hidden: readonly CategoryKey[]): void;
  setHiddenOperatorGroups(hidden: readonly OperatorGroup[]): void;
  setTrainDim(share: number, bright: readonly number[]): void;
  setColourMode(mode: ColourMode): void;
  setLabelMode(mode: LabelMode): void;
  setHidden(hidden: boolean): void;
  /** The forge manifest, so the worker can place cars (live frames only). */
  setCarCatalog(manifest: unknown): void;
  setView(view: CarViewInput): void;
  /** Lets the shape packs of a worker that started early (`holdPacks`) download. */
  releasePacks(): void;
  /** The exaggeration trains are lifted by (0 puts them at sea level on a flat map); live frames only. */
  setElevation(scale: number): void;
  /** The shown trains nearest a point and how many are in view (the text path to the map). */
  nearest(request: NearestRequest): Promise<NearestTrains>;
  /** The visitor changed the reduced motion preference while the page is open. */
  setReducedMotion(reduced: boolean): void;
  /** Starts, steers or ends the playback of a past hour (live frames only). */
  playback(command: PlaybackCommand): void;
  terminate(): void;
}

/**
 * The later of two frames with what the worker sent in the earlier one alone. It sends the ids and labels of a group
 * only when they change, the selected route with its heights when it changes, the stops when their times change and
 * the deck when it differs, so a frame that is passed over (two came due in one animation frame) must not take them
 * with it.
 */
function carriedOver(earlier: FrameMessage, later: FrameMessage): FrameMessage {
  const groups = later.frame.groups.map((group, index) => {
    const before = earlier.frame.groups[index];
    return group.ids || !before?.ids ? group : { ...group, ids: before.ids, labels: before.labels };
  });
  const route = later.selectionPath ? later : earlier;
  return {
    ...later,
    frame: { ...later.frame, groups },
    selectionPath: route.selectionPath,
    selectionHeights: route.selectionHeights,
    selectionStops: later.selectionStops ?? earlier.selectionStops,
    deck: later.deck ?? earlier.deck,
  };
}

/**
 * `timeOrigin` is the Unix time in milliseconds at the zero of the animation frame time stamps
 * (`performance.timeOrigin`): the instants sent to the worker are Unix times, which the worker reads off its own
 * `performance.timeOrigin + performance.now()`.
 */
export function createMotionClient(
  worker: WorkerLike,
  handlers: MotionHandlers,
  timeOrigin: number = performance.timeOrigin,
): MotionClient {
  const schedule = new FrameSchedule<FrameMessage>();
  const continuityWaiters: ((report: ContinuityTotals | null) => void)[] = [];
  const diagnosticsWaiters: ((data: LiveDiagnostics) => void)[] = [];
  const nearestWaiters = new Map<
    number,
    { resolve: (result: NearestTrains) => void; reject: (error: Error) => void }
  >();
  let nextNearestId = 1;

  worker.addEventListener("message", ({ data }) => {
    switch (data.type) {
      case "frame":
        schedule.arrived(data.shownAt === undefined ? undefined : data.shownAt - timeOrigin, data);
        break;
      case "status":
        handlers.onStatus(data.status);
        break;
      case "live-selection":
        handlers.onLiveSelection?.(data.info);
        break;
      case "selection-drawn":
        handlers.onSelectionDrawn?.(data.drawn, data.key);
        break;
      case "playback":
        handlers.onPlayback?.(data.state);
        break;
      case "continuity":
        continuityWaiters.shift()?.(data.report);
        break;
      case "diagnostics":
        diagnosticsWaiters.shift()?.(data.data);
        break;
      case "nearest-trains": {
        const waiter = nearestWaiters.get(data.id);
        nearestWaiters.delete(data.id);
        waiter?.resolve(data.result);
        break;
      }
    }
  });

  return {
    startLive(palette, config) {
      worker.postMessage({ type: "init-live", palette, config });
    },
    continuity(action, sample) {
      if (action === "start") {
        worker.postMessage({
          type: "continuity",
          action,
          ...(sample === undefined ? {} : { sample }),
        });
        return Promise.resolve(null);
      }
      return new Promise((resolve) => {
        continuityWaiters.push(resolve);
        worker.postMessage({ type: "continuity", action });
      });
    },
    diagnostics() {
      return new Promise((resolve) => {
        diagnosticsWaiters.push(resolve);
        worker.postMessage({ type: "diagnostics" });
      });
    },
    frame(frameTimeMs, wanted) {
      const { show, ask } = schedule.frame(frameTimeMs, wanted);
      for (const at of ask) worker.postMessage({ type: "tick", now: timeOrigin + at });
      const [first, ...later] = show;
      if (first) {
        const data = later.reduce(carriedOver, first);
        handlers.onFrame(
          data.frame,
          data.selectionPath,
          data.selectionHeights,
          data.deck,
          data.selectionStops,
          schedule.time,
        );
      }
    },
    select(id) {
      worker.postMessage({ type: "select", id });
    },
    setPalette(palette) {
      worker.postMessage({ type: "palette", palette });
    },
    setHiddenCategories(hidden) {
      worker.postMessage({ type: "categories", hidden });
    },
    setHiddenOperatorGroups(hidden) {
      worker.postMessage({ type: "operator-groups", hidden });
    },
    setTrainDim(share, bright) {
      worker.postMessage({ type: "train-dim", share, bright });
    },
    setColourMode(mode) {
      worker.postMessage({ type: "colour-mode", mode });
    },
    setLabelMode(mode) {
      worker.postMessage({ type: "label-mode", mode });
    },
    setHidden(hidden) {
      worker.postMessage({ type: "visibility", hidden });
    },
    setCarCatalog(manifest) {
      worker.postMessage({ type: "car-catalog", manifest });
    },
    setView(view) {
      worker.postMessage({ type: "view", view });
    },
    releasePacks() {
      worker.postMessage({ type: "release-packs" });
    },
    setElevation(scale) {
      worker.postMessage({ type: "elevation", scale });
    },
    nearest(request) {
      return new Promise((resolve, reject) => {
        const id = nextNearestId++;
        nearestWaiters.set(id, { resolve, reject });
        worker.postMessage({ type: "nearest", id, request });
      });
    },
    setReducedMotion(reduced) {
      worker.postMessage({ type: "reduced-motion", reduced });
    },
    playback(command) {
      worker.postMessage({ type: "playback", command });
    },
    terminate() {
      for (const waiter of nearestWaiters.values()) {
        waiter.reject(new Error("the worker was terminated"));
      }
      nearestWaiters.clear();
      worker.terminate();
    },
  };
}
