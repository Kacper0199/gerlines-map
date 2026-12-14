import { lazy, Suspense } from "react";
import { usePanelStore } from "../state/panel-store.ts";
import { usePlaceStore } from "../state/place-store.ts";
import { useAppStore } from "../state/store.ts";
import { useStatsStore } from "./store.ts";

const StatsPanel = lazy(() => import("./StatsPanel.tsx"));

/** Opens the panel; a station card that was open becomes the area, so its statistics are one press away. */
export function openStatistics(): void {
  const station = usePlaceStore.getState().station;
  useAppStore.getState().select(null);
  usePlaceStore.getState().selectStation(null);
  const stats = useStatsStore.getState();
  if (station !== null) stats.setArea({ kind: "station", id: station.id, name: station.name });
  usePanelStore.getState().open("stats");
}

/** The Statistics entry: opens the panel, or closes it when it holds the slot. */
export function toggleStatistics(): void {
  if (usePanelStore.getState().active === "stats") usePanelStore.getState().close("stats");
  else openStatistics();
}

/** The panel in the card slot of the shell, loaded on demand. */
export function StatsSlot({ phone }: { phone: boolean }) {
  return (
    <Suspense fallback={null}>
      <StatsPanel phone={phone} />
    </Suspense>
  );
}
