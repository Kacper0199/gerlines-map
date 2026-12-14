import type { ScreenAction } from "@gerlines/assistant-contract";
import { apiFetch } from "../../api-fetch.ts";
import { seedTripOfKey } from "../../hooks/use-frame-trip.ts";
import { fetchTrainDetail } from "../../hooks/use-train-detail.ts";
import { berlinLocalOf } from "../../journeys/berlin-time.ts";
import { plannerStationOf } from "../../journeys/planner-address.ts";
import { usePlannerStore } from "../../journeys/planner-store.ts";
import { AVAILABLE_LAYERS, type LayerId } from "../../layers/layer-state.ts";
import { useLayers } from "../../layers/store.ts";
import { liveTrainId } from "../../live/train-ids.ts";
import { isLandCode } from "../../map/style/map-styles.ts";
import { usePlaybackStore } from "../../playback/store.ts";
import { STATION_ZOOM } from "../../search/choose.ts";
import { type FetchLike, fetchStation } from "../../search/search-client.ts";
import { usePlaceStore } from "../../state/place-store.ts";
import { useAppStore } from "../../state/store.ts";
import { keepSideFor } from "./kept-side.ts";
import { fetchLineBox } from "./line-box.ts";

/** `missing`: the API or the map does not know the thing now. `time`: no recording covers the instant. */
export type ActionFailure = "missing" | "time" | "error";
/** `dropped`: something newer was asked before the answer came, so nothing changed. */
export type ActionResult = "done" | "dropped" | ActionFailure;

/** Whether the action is still wanted after a wait; a later one or a close drops it before it changes the page. */
export type StillWanted = () => boolean;
const always: StillWanted = () => true;

const browserFetch: FetchLike = (input, init) => apiFetch(input, init);

function clearSelection(): void {
  useAppStore.getState().select(null);
  usePlaceStore.getState().selectStation(null);
}

function failureKind(kind: string): ActionFailure {
  return kind === "not-found" ? "missing" : "error";
}

/**
 * Opens a train the assistant named: live by its frame key from the detail; in a playback by its trip instance, which
 * the card of the hour turns into that hour's key (live keys name other trains there).
 */
async function showTrain(
  trainId: string,
  fetch: FetchLike,
  wanted: StillWanted,
): Promise<ActionResult> {
  if (usePlaybackStore.getState().state !== null) {
    keepSideFor(trainId);
    usePlaceStore.getState().selectStation(null);
    useAppStore.getState().select(trainId);
    return "done";
  }
  const answer = await fetchTrainDetail(trainId, { fetch });
  if (!wanted()) return "dropped";
  if (answer.kind !== "ok") return failureKind(answer.kind);
  const { frameKey } = answer.detail;
  if (frameKey !== null) seedTripOfKey(frameKey, trainId);
  keepSideFor(trainId);
  usePlaceStore.getState().selectStation(null);
  useAppStore.getState().select(frameKey === null ? trainId : liveTrainId(frameKey));
  return "done";
}

async function showStation(
  stationId: string,
  fetch: FetchLike,
  wanted: StillWanted,
): Promise<ActionResult> {
  const answer = await fetchStation(stationId, { fetch, followRedirect: true });
  if (!wanted()) return "dropped";
  if (answer.kind !== "ok") return failureKind(answer.kind);
  const { kind: _kind, ...station } = answer.station;
  keepSideFor(station.id);
  useAppStore.getState().select(null);
  const place = usePlaceStore.getState();
  place.selectStation(station);
  place.requestCamera({ kind: "point", lon: station.lon, lat: station.lat, zoom: STATION_ZOOM });
  return "done";
}

function showLand(code: string): ActionResult {
  if (!isLandCode(code)) return "missing";
  clearSelection();
  useAppStore.getState().setFocusLand(code);
  return "done";
}

async function showLine(
  lineId: string,
  fetch: FetchLike,
  wanted: StillWanted,
): Promise<ActionResult> {
  const answer = await fetchLineBox(lineId, fetch);
  if (!wanted()) return "dropped";
  if (answer.kind !== "ok") return failureKind(answer.kind);
  clearSelection();
  usePlaceStore.getState().requestCamera({ kind: "box", bbox: answer.bbox });
  return "done";
}

async function showTime(at: string | null): Promise<ActionResult> {
  const playback = usePlaybackStore.getState();
  if (playback.send === null) return "error";
  if (at === null) {
    playback.stop();
    return "done";
  }
  const seconds = Math.floor(Date.parse(at) / 1000);
  if (playback.listStatus !== "ready") await playback.loadList();
  const windows = usePlaybackStore.getState().list?.windows ?? [];
  if (!windows.some((window) => window.start <= seconds && seconds < window.end)) return "time";
  usePlaybackStore.getState().start(seconds);
  return "done";
}

async function openJourney(
  action: Extract<ScreenAction, { type: "openJourney" }>,
  fetch: FetchLike,
  wanted: StillWanted,
): Promise<ActionResult> {
  const [from, to] = await Promise.all([
    fetchStation(action.fromStationId, { fetch, followRedirect: true }),
    fetchStation(action.toStationId, { fetch, followRedirect: true }),
  ]);
  if (!wanted()) return "dropped";
  if (from.kind !== "ok") return failureKind(from.kind);
  if (to.kind !== "ok") return failureKind(to.kind);
  keepSideFor("journeys");
  clearSelection();
  const planner = usePlannerStore.getState();
  planner.openPlanner();
  planner.setFrom(plannerStationOf(from.station));
  planner.setTo(plannerStationOf(to.station));
  planner.setTime(action.time === null ? null : berlinLocalOf(Date.parse(action.time)));
  planner.setArriveBy(action.arriveBy);
  void planner.search();
  return "done";
}

function setLayer(layer: LayerId, visible: boolean): ActionResult {
  if (!(AVAILABLE_LAYERS as readonly string[]).includes(layer)) return "missing";
  useLayers.getState().setLayer(layer, visible);
  return "done";
}

async function perform(
  action: ScreenAction,
  fetch: FetchLike,
  wanted: StillWanted,
): Promise<ActionResult> {
  switch (action.type) {
    case "flyTo":
      if (action.target.kind === "land") return showLand(action.target.landCode);
      return action.target.kind === "train"
        ? showTrain(action.target.trainId, fetch, wanted)
        : showStation(action.target.stationId, fetch, wanted);
    case "openTrain":
      return showTrain(action.trainId, fetch, wanted);
    case "openStation":
      return showStation(action.stationId, fetch, wanted);
    case "openLine":
      return showLine(action.lineId, fetch, wanted);
    case "setLayer":
      return setLayer(action.layer, action.visible);
    case "setTime":
      return showTime(action.at);
    case "setColourMode":
      useAppStore.getState().setColourMode(action.mode);
      return "done";
    case "openJourney":
      return openJourney(action, fetch, wanted);
  }
}

/** Runs one screen action through the stores the rest of the page uses; ids are asked from our API first. */
export async function runAction(
  action: ScreenAction,
  fetch: FetchLike = browserFetch,
  wanted: StillWanted = always,
): Promise<ActionResult> {
  try {
    return await perform(action, fetch, wanted);
  } catch {
    return "error";
  }
}
