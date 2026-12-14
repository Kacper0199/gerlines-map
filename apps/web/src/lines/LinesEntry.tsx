import { lazy, type RefObject, Suspense, useEffect } from "react";
import type { TrainMap } from "../map/train-map.ts";
import { usePanelStore } from "../state/panel-store.ts";
import { parseLinesAddress, writeLinesAddress } from "./address.ts";
import { openExplorer, openLine, useLinesStore } from "./store.ts";

const LineRuntime = lazy(() => import("./LineRuntime.tsx"));
const LineView = lazy(() =>
  import("./LineView.tsx").then((module) => ({ default: module.LineView })),
);
const LinesExplorer = lazy(() =>
  import("./LinesExplorer.tsx").then((module) => ({ default: module.LinesExplorer })),
);

function shownAddress(): { lineId: string | null; explorer: boolean } {
  const panels = usePanelStore.getState();
  const panel = panels.active ?? panels.returnTo;
  const { lineId } = useLinesStore.getState();
  return { lineId, explorer: lineId === null && panel === "lines" };
}

/** A link opens its line or the explorer once; afterwards the address follows what is open. */
function useLinesAddress(): void {
  useEffect(() => {
    const linked = parseLinesAddress(window.location.search);
    if (linked.lineId !== null) openLine(linked.lineId);
    else if (linked.explorer) openExplorer();
    const write = () => {
      const next = writeLinesAddress(window.location.search, shownAddress());
      if (next === window.location.search) return;
      window.history.replaceState(
        window.history.state,
        "",
        `${window.location.pathname}${next}${window.location.hash}`,
      );
    };
    const stops = [useLinesStore.subscribe(write), usePanelStore.subscribe(write)];
    return () => {
      for (const stop of stops) stop();
    };
  }, []);
}

/**
 * The lines views' share of the page outside the panel: the address, and while a line is open the runtime that reads
 * its answers and draws it on the map. Its code loads with the first line.
 */
export function LinesHost({ handle }: { handle: RefObject<TrainMap | null> }) {
  const lineId = useLinesStore((state) => state.lineId);
  useLinesAddress();
  if (lineId === null) return null;
  return (
    <Suspense fallback={null}>
      <LineRuntime key={lineId} handle={handle} lineId={lineId} />
    </Suspense>
  );
}

/** The body of the two lines views of the navigation stack: the explorer and one line. */
export function LinesPanelView({ view }: { view: "lines" | "line" }) {
  return (
    <Suspense fallback={null}>
      {view === "line" ? (
        <LineView />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto pt-1">
          <LinesExplorer />
        </div>
      )}
    </Suspense>
  );
}
