import { usePlannerStore } from "./planner-store.ts";

/** Closes the shown journey's details and gives the focus back to its row; the planner and its list stay. */
export function closeJourneyDetails(): void {
  const row = document.querySelector<HTMLElement>("[data-slot=journey-row][aria-pressed=true]");
  usePlannerStore.getState().select(null);
  row?.focus();
}
