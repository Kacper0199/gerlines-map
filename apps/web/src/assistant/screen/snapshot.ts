import type { ScreenAction } from "@gerlines/assistant-contract";
import { type PlannerStation, usePlannerStore } from "../../journeys/planner-store.ts";
import type { LayerSwitches } from "../../layers/layer-state.ts";
import { useLayers } from "../../layers/store.ts";
import type { LandCode } from "../../map/style/map-styles.ts";
import type { ColourMode } from "../../modes/colour-mode.ts";
import { usePlaybackStore } from "../../playback/store.ts";
import { type PanelId, usePanelStore } from "../../state/panel-store.ts";
import { type StationSelection, usePlaceStore } from "../../state/place-store.ts";
import { useAppStore } from "../../state/store.ts";
import { keepSideFor } from "./kept-side.ts";
import { type CameraView, cameraNow, restoreCamera } from "./map-port.ts";
import { tripOfSelection } from "./selection.ts";

/** Everything a screen action can change, read before it runs. */
export interface ScreenSnapshot {
  readonly selectedId: string | null;
  readonly station: StationSelection | null;
  readonly panel: PanelId | null;
  readonly land: LandCode | null;
  readonly colourMode: ColourMode;
  readonly layers: LayerSwitches;
  readonly playback: { readonly position: number; readonly playing: boolean } | null;
  readonly planner: {
    readonly from: PlannerStation | null;
    readonly to: PlannerStation | null;
    readonly time: string | null;
    readonly arriveBy: boolean;
  };
  readonly camera: CameraView | null;
}

export function readScreen(): ScreenSnapshot {
  const app = useAppStore.getState();
  const slot = usePanelStore.getState();
  const playback = usePlaybackStore.getState().state;
  const { from, to, time, arriveBy } = usePlannerStore.getState();
  return {
    selectedId: app.selectedId,
    station: usePlaceStore.getState().station,
    panel: slot.active ?? slot.returnTo,
    land: app.focusLand,
    colourMode: app.colourMode,
    layers: useLayers.getState().on,
    playback: playback && { position: playback.position, playing: playback.playing },
    planner: { from, to, time, arriveBy },
    camera: cameraNow(),
  };
}

function restoreSelection(before: ScreenSnapshot): void {
  keepSideFor(
    tripOfSelection(before.selectedId) ?? before.selectedId ?? before.station?.id ?? before.panel,
  );
  useAppStore.getState().select(before.selectedId);
  usePlaceStore.getState().selectStation(before.station);
  useAppStore.getState().setFocusLand(before.land);
}

function restorePlayback(before: ScreenSnapshot): void {
  const playback = usePlaybackStore.getState();
  if (before.playback === null) playback.stop();
  else playback.start(Math.floor(before.playback.position), before.playback.playing);
}

function restorePlanner(before: ScreenSnapshot): void {
  const planner = usePlannerStore.getState();
  planner.clearResults();
  planner.setFrom(before.planner.from);
  planner.setTo(before.planner.to);
  planner.setTime(before.planner.time);
  planner.setArriveBy(before.planner.arriveBy);
  if (before.panel === "journeys") return;
  planner.closePlanner();
  if (before.panel !== null) usePanelStore.getState().open(before.panel);
}

/** Takes back what one action changed and leaves everything else as it is now. */
export function undoAction(action: ScreenAction, before: ScreenSnapshot): void {
  switch (action.type) {
    case "setLayer":
      useLayers.getState().setLayer(action.layer, before.layers[action.layer]);
      return;
    case "setColourMode":
      useAppStore.getState().setColourMode(before.colourMode);
      return;
    case "setTime":
      restorePlayback(before);
      return;
    case "openJourney":
      restorePlanner(before);
      break;
    default:
      break;
  }
  restoreSelection(before);
  restoreCamera(before.camera);
}
