import { liveKeyOf } from "../live/train-ids.ts";
import type { LandCode } from "../map/style/map-styles.ts";
import type { Camera } from "../state/place-store.ts";
import type { HistoryMode } from "./history-step.ts";
import {
  parseUrlView,
  readableSearch,
  sameSelection,
  type UrlView,
  writeUrlView,
} from "./url-state.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const CAMERA_WRITE_MS = 300;

export interface SelectionSnapshot {
  readonly selectedId: string | null;
  readonly stationId: string | null;
  /** A station the address named that the API does not know; it leaves the address by replace. */
  readonly missingStationId: string | null;
  /** A train the address named that the API does not know; it leaves the address by replace, its card stays. */
  readonly missingTrainId?: string | null;
  readonly land: LandCode | null;
  /** Minutes of the shown station's open reach. */
  readonly reach?: number;
  /** The id the address named for the shown station, which the API answered with it; it leaves the address by replace. */
  readonly addressedAs?: string;
}

export interface UrlSyncEnvironment {
  readonly location: Pick<Location, "pathname" | "search" | "hash">;
  readonly history: Pick<History, "pushState" | "replaceState">;
  addPopListener(listener: () => void): () => void;
  /** The trip instance a frame key stands for, null when it cannot be told. */
  trainOfKey(key: number): Promise<string | null>;
  setTimer?(callback: () => void, ms: number): () => void;
  /** Turns a push into a rewrite when another sync already pushed for the same click. */
  step?(mode: HistoryMode): HistoryMode;
  /** Hears the view parameters an address named but could not be read, as they leave it. */
  onUnreadable?(names: readonly string[]): void;
}

export interface UrlSyncTarget {
  snapshot(): SelectionSnapshot;
  subscribe(listener: () => void): () => void;
  apply(view: UrlView, cause: "load" | "pop"): void;
}

export interface UrlSync {
  /** The camera the map rests at, null where it rests on the untouched national overview. */
  cameraMoved(camera: Camera | null): void;
  stop(): void;
}

function defaultTimer(callback: () => void, ms: number): () => void {
  const id = setTimeout(callback, ms);
  return () => clearTimeout(id);
}

function placeOf(
  train: string | null,
  { stationId, reach }: SelectionSnapshot,
): Pick<UrlView, "train" | "station" | "reach"> {
  if (train !== null || stationId === null) return { train, station: null };
  return { train, station: stationId, ...(reach === undefined ? {} : { reach }) };
}

/** The train the address names: none for a linked train the API does not know. */
function shownTrain(found: string | null, snapshot: SelectionSnapshot): string | null {
  return found === snapshot.missingTrainId ? null : found;
}

/**
 * The step only lets go of a station or a train the address named that the API does not know, names again a train
 * whose detail came after all, or follows a station id the address named in a folded form: each replaces the entry.
 */
function replacesMissing(
  latest: UrlView,
  next: UrlView,
  snapshot: SelectionSnapshot,
  missingBefore: string | null,
): boolean {
  const station =
    latest.station !== null &&
    latest.station === snapshot.missingStationId &&
    next.station === null;
  const train =
    latest.train !== null && latest.train === snapshot.missingTrainId && next.train === null;
  const regained = missingBefore !== null && latest.train === null && next.train === missingBefore;
  const resolved = snapshot.addressedAs !== undefined && latest.station === snapshot.addressedAs;
  return station || train || regained || resolved;
}

/**
 * Keeps the address and the selection in step. A new selection (train, station, Land) is a new
 * history entry, so Back returns to the one before; camera moves replace the current entry. Back
 * and Forward hand the entry's view to `apply`; so does the first load. A train picked on the map
 * is written by its trip instance, looked up from its frame key. What an apply changes never adds an
 * entry, so Back always leaves an entry whose station fails to load.
 */
export function startUrlSync(environment: UrlSyncEnvironment, target: UrlSyncTarget): UrlSync {
  const { location, history } = environment;
  const timer = environment.setTimer ?? defaultTimer;
  let generation = 0;
  let applying = false;
  let cancelCamera: (() => void) | undefined;
  let cancelReach: (() => void) | undefined;

  const current = () => parseUrlView(location.search);
  const write = (view: UrlView, mode: HistoryMode, claimed = false) => {
    const search = writeUrlView(location.search, view);
    if (search === location.search) return;
    history[claimed ? mode : (environment.step?.(mode) ?? mode)](
      null,
      "",
      `${location.pathname}${search}${location.hash}`,
    );
  };

  let lastSelected: string | null = null;
  let lastMissingTrain: string | null = null;
  let lastStation: string | null = null;

  const trainOf = async (
    selectedId: string | null,
    previous: string | null,
  ): Promise<string | null | undefined> => {
    if (selectedId === null) return null;
    if (UUID.test(selectedId)) return selectedId.toLowerCase();
    const key = liveKeyOf(selectedId);
    if (key === null) return null;
    const known = current().train;
    const train = await environment.trainOfKey(key);
    if (train !== null) return train;
    return known !== null && previous?.toLowerCase() === known ? known : null;
  };

  /** What the address names but cannot be read leaves it, in place of the entry, so a shared link never keeps it. */
  const dropUnreadable = () => {
    const readable = readableSearch(location.search);
    if (readable === location.search) return;
    const kept = new URLSearchParams(readable);
    const dropped = [...new URLSearchParams(location.search).keys()].filter(
      (name) => !kept.has(name),
    );
    history.replaceState(null, "", `${location.pathname}${readable}${location.hash}`);
    environment.onUnreadable?.(dropped);
  };

  const apply = (cause: "load" | "pop") => {
    applying = true;
    try {
      target.apply(current(), cause);
    } finally {
      applying = false;
    }
    dropUnreadable();
  };

  /** The slider moves in steps; the address takes the minutes once it rests, without an entry of its own. */
  const writeReachAtRest = () => {
    cancelReach?.();
    cancelReach = timer(() => {
      cancelReach = undefined;
      const { stationId, reach } = target.snapshot();
      const view = current();
      if (reach === undefined || view.reach === undefined || view.station !== stationId) return;
      write({ ...view, reach }, "replaceState");
    }, CAMERA_WRITE_MS);
  };

  /** A new selection claims its history step in the task of the click, before its train is looked up. */
  const claimStep = (snapshot: SelectionSnapshot, fromApply: boolean): HistoryMode | undefined => {
    const moved = lastSelected !== snapshot.selectedId || lastStation !== snapshot.stationId;
    lastSelected = snapshot.selectedId;
    lastStation = snapshot.stationId;
    return moved && !fromApply && environment.step ? environment.step("pushState") : undefined;
  };

  const onChange = async () => {
    generation += 1;
    const mine = generation;
    const fromApply = applying;
    const snapshot = target.snapshot();
    const previous = lastSelected;
    const claimed = claimStep(snapshot, fromApply);
    const found = await trainOf(snapshot.selectedId, previous);
    if (mine !== generation || found === undefined) return;
    const train = shownTrain(found, snapshot);
    const latest = current();
    const next: UrlView = {
      ...placeOf(train, snapshot),
      land: snapshot.land,
      camera: latest.camera,
    };
    if (sameSelection(next, latest)) {
      if (next.reach !== latest.reach) writeReachAtRest();
      return;
    }
    const missing = lastMissingTrain;
    lastMissingTrain = shownTrain(found, snapshot) === null ? found : null;
    if (fromApply || replacesMissing(latest, next, snapshot, missing)) write(next, "replaceState");
    else write(next, claimed ?? "pushState", claimed !== undefined);
  };

  const unsubscribe = target.subscribe(() => void onChange());
  const removePop = environment.addPopListener(() => {
    generation += 1;
    apply("pop");
  });
  apply("load");

  return {
    cameraMoved(camera) {
      cancelCamera?.();
      cancelCamera = timer(() => {
        cancelCamera = undefined;
        write({ ...current(), camera }, "replaceState");
      }, CAMERA_WRITE_MS);
    },
    stop() {
      cancelCamera?.();
      cancelReach?.();
      unsubscribe();
      removePop();
    },
  };
}
