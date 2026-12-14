import { usePanelStore } from "../state/panel-store.ts";
import { usePlaceStore } from "../state/place-store.ts";
import { useAppStore } from "../state/store.ts";
import { usePlannerStore } from "./planner-store.ts";

/** The Journey entry: opens the planner in the card slot, or closes it when it holds the slot. */
export function togglePlanner(): void {
  const planner = usePlannerStore.getState();
  if (usePanelStore.getState().active === "journeys") {
    planner.closePlanner();
    return;
  }
  useAppStore.getState().select(null);
  usePlaceStore.getState().selectStation(null);
  planner.openPlanner();
}
