import { mapCanvas, restoreFocus, slotButton } from "../../../a11y/focus.ts";
import { closeInView } from "../../../inview/store.ts";
import { usePlannerStore } from "../../../journeys/planner-store.ts";
import { closeLine, closeLines } from "../../../lines/store.ts";
import { returnToReach } from "../../../reach/open-journey.ts";
import { type PanelId, usePanelStore } from "../../../state/panel-store.ts";
import { usePlaceStore } from "../../../state/place-store.ts";
import { useAppStore } from "../../../state/store.ts";
import { useStatsStore } from "../../../stats/store.ts";
import type { PanelViewKind } from "./panel-view.ts";

const inViewEntry = () =>
  slotButton("inview-button")() ?? slotButton("layers-button")() ?? mapCanvas();

/** Where the focus goes when a view closes and took the focus with it: the control that opened it, else the map. */
const FOCUS_AFTER: Readonly<Record<PanelViewKind, () => HTMLElement | null>> = {
  home: mapCanvas,
  train: mapCanvas,
  station: mapCanvas,
  stats: slotButton("stats-button"),
  journeys: slotButton("planner-button"),
  inview: inViewEntry,
  lines: slotButton("lines-entry"),
  line: mapCanvas,
};

function closePanel(panel: PanelId, toHome = false): void {
  if (panel === "stats") useStatsStore.getState().setOpen(false);
  else if (panel === "journeys") usePlannerStore.getState().closePlanner();
  else if (panel === "inview") closeInView();
  else if (panel === "line" && !toHome) closeLine();
  else closeLines();
}

/**
 * Back: the view on top closes and the one under it shows again. The planner is set aside, so its search and its
 * journeys are there when Journey opens it again; Close forgets them.
 */
export function closeView(view: PanelViewKind): void {
  if (view === "home") return;
  if (view === "train") useAppStore.getState().select(null);
  else if (view === "station") usePlaceStore.getState().selectStation(null);
  else if (view === "journeys") {
    if (returnToReach()) return;
    usePlannerStore.getState().setAside();
  } else closePanel(view);
  restoreFocus(FOCUS_AFTER[view]);
}

/** Close: every view above home closes, the panel that waited behind a card included. */
export function closeToHome(stack: readonly PanelViewKind[]): void {
  useAppStore.getState().select(null);
  usePlaceStore.getState().selectStation(null);
  const panels = usePanelStore.getState();
  const panel = panels.active ?? panels.returnTo;
  if (panel !== null) closePanel(panel, true);
  restoreFocus(FOCUS_AFTER[stack[1] ?? "home"]);
}
