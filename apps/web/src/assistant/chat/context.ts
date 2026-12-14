import type { ClientContext } from "@gerlines/assistant-contract";
import { LAYER_IDS } from "../../layers/layer-state.ts";
import { useLayers } from "../../layers/store.ts";
import { usePlaybackStore } from "../../playback/store.ts";
import { usePlaceStore } from "../../state/place-store.ts";
import { useAppStore } from "../../state/store.ts";
import { isUuid, tripOfSelection } from "../screen/selection.ts";

/** An instant as the contract writes it: whole seconds, UTC. */
export function instantOf(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");
}

function selectedThing(): ClientContext["selected"] {
  const trainId = tripOfSelection(useAppStore.getState().selectedId);
  if (trainId !== null) return { kind: "train", id: trainId };
  const stationId = usePlaceStore.getState().station?.id ?? null;
  return isUuid(stationId) ? { kind: "station", id: stationId } : null;
}

/** What the map shows right now, in the fields the assistant service checks. */
export function clientContext(): ClientContext {
  const { status, colourMode } = useAppStore.getState();
  const layers = useLayers.getState().on;
  const playing = usePlaybackStore.getState().state !== null;
  return {
    at: status.dataTimeMs === undefined ? null : instantOf(status.dataTimeMs),
    clock: playing ? "playback" : status.state === "recorded" ? "replay" : "live",
    selected: selectedThing(),
    colourMode,
    layers: LAYER_IDS.filter((id) => layers[id]),
  };
}
