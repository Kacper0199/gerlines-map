import { closeInView, openInView } from "../inview/store.ts";
import { closeLines, openExplorer, openLine, useLinesStore } from "../lines/store.ts";
import { usePanelStore } from "../state/panel-store.ts";
import { browserStep } from "./history-step.ts";
import { type AddressedPanel, startPanelSync, startWhenPanelShown } from "./panel-sync.ts";

function open(panel: AddressedPanel, lineId: string | null, from: AddressedPanel | null): void {
  if (panel === "inview") openInView();
  else if (panel === "lines") openExplorer();
  else if (panel === "line") {
    if (lineId === null) openExplorer();
    else openLine(lineId, from === "lines");
  } else usePanelStore.getState().open(panel);
}

function close(panel: AddressedPanel): void {
  if (panel === "inview") closeInView();
  else if (panel === "lines" || panel === "line") closeLines();
  else usePanelStore.getState().close(panel);
}

const shownPanel = () => {
  const { active, returnTo } = usePanelStore.getState();
  return active ?? returnTo;
};

/** The statistics address, loaded only for a visit whose address names the statistics or that opens them. */
function statsAddress(traversals: () => number): { stop(): void } {
  return startWhenPanelShown(
    "stats",
    {
      search: () => window.location.search,
      shown: shownPanel,
      subscribe: (listener) => usePanelStore.subscribe(listener),
    },
    () =>
      import("../stats/browser-address.ts").then((module) =>
        module.browserStatsAddress(traversals),
      ),
  );
}

/** The panel history over the window and the panel store, started once the map is mounted with the Back and Forward count. */
export function browserPanelSync(traversals: () => number): { stop(): void } {
  const panels = startPanelSync(
    {
      location: window.location,
      history: window.history,
      addPopListener: (listener) => {
        window.addEventListener("popstate", listener);
        return () => window.removeEventListener("popstate", listener);
      },
      step: browserStep,
    },
    {
      shown: shownPanel,
      subscribe: (listener) => {
        const stops = [usePanelStore.subscribe(listener), useLinesStore.subscribe(listener)];
        return () => {
          for (const stop of stops) stop();
        };
      },
      lineId: () => useLinesStore.getState().lineId,
      open,
      close,
    },
  );
  const stats = statsAddress(traversals);
  return {
    stop() {
      panels.stop();
      stats.stop();
    },
  };
}
