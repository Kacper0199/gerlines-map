import { lazy, type RefObject, Suspense } from "react";
import { NARROW_DESKTOP_QUERY, useMediaQuery } from "../hooks/use-media-query.ts";
import type { TrainMap } from "../map/train-map.ts";
import { usePanelOpen } from "../state/panel-store.ts";
import { useSideStore } from "../state/side-store.ts";
import { usePlannerAddress } from "./planner-address.ts";
import { usePlannerStore } from "./planner-store.ts";

const LazyPanel = lazy(() =>
  import("./PlannerPanel.tsx").then((module) => ({ default: module.PlannerPanel })),
);
const LazyDetails = lazy(() =>
  import("./JourneyDetailsCard.tsx").then((module) => ({ default: module.JourneyDetailsCard })),
);
const LazyMap = lazy(() =>
  import("./JourneyMap.tsx").then((module) => ({ default: module.JourneyMap })),
);

/** The planner view of the side panel and of the phone sheet, loaded the first time the planner opens. */
export function JourneyPlannerPanel(_host: { phone: boolean }) {
  const open = usePanelOpen("journeys");
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <LazyPanel />
    </Suspense>
  );
}

/** The shown journey beside the side panel on a wide screen; a narrower one shows it under its row. */
export function JourneyDetailsBeside() {
  const open = usePanelOpen("journeys");
  const exploring = useSideStore((state) => state.side === "explore");
  const narrow = useMediaQuery(NARROW_DESKTOP_QUERY);
  const selected = usePlannerStore((state) => state.selectedId !== null);
  if (!(open && exploring && selected) || narrow) return null;
  return (
    <div className="pointer-events-none absolute top-[68px] bottom-28 left-[calc(var(--gl-panel-w)+2*var(--gl-edge-gap))] w-[400px]">
      <Suspense fallback={null}>
        <LazyDetails />
      </Suspense>
    </div>
  );
}

/** The planner in the address, and its journey on the map while it is open or waits behind a card. */
export function JourneyPlannerMap({ handle }: { handle: RefObject<TrainMap | null> }) {
  usePlannerAddress();
  const open = usePlannerStore((state) => state.open);
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <LazyMap handle={handle} />
    </Suspense>
  );
}

export { togglePlanner } from "./toggle-planner.ts";
