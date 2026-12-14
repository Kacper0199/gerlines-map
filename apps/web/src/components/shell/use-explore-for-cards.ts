import { useEffect } from "react";
import { sideKeptFor } from "../../assistant/screen/kept-side.ts";
import { usePanelStore } from "../../state/panel-store.ts";
import { usePlaceStore } from "../../state/place-store.ts";
import { useSideStore } from "../../state/side-store.ts";
import { useAppStore } from "../../state/store.ts";

/**
 * The card slot lives on the Explore side, so a train, a station or a panel (statistics, trains in view, the planner)
 * that opens while the assistant shows brings Explore back, and the card is never hidden behind the other side.
 */
export function useExploreForCards(): void {
  const selectedId = useAppStore((state) => state.selectedId);
  const station = usePlaceStore((state) => state.station?.id ?? state.missingStation?.id ?? null);
  const panel = usePanelStore((state) => state.active);
  useEffect(() => {
    const subject = selectedId ?? station ?? panel;
    if (subject === null || sideKeptFor(subject)) return;
    useSideStore.getState().setSide("explore");
  }, [selectedId, station, panel]);
}
