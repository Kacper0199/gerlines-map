import { useJourneysCopy } from "@gerlines/i18n/journeys";
import { IconButton } from "@gerlines/ui";
import { CloseIcon } from "@gerlines/ui/icons";
import { slotButton } from "../a11y/focus.ts";
import { StandaloneOnly } from "../components/shell/panel/host.tsx";
import { useEscape } from "../hooks/use-escape.ts";
import { JourneyResults } from "./JourneyResults.tsx";
import { PlannerForm } from "./PlannerForm.tsx";
import { usePlannerStore } from "./planner-store.ts";

function closeToEntry(): void {
  usePlannerStore.getState().closePlanner();
  requestAnimationFrame(() => slotButton("planner-button")()?.focus());
}

/** The journey planner: the form and under it the journeys it found, scrolling as one. */
export function PlannerPanel() {
  const { journeys } = useJourneysCopy();
  useEscape(closeToEntry);
  return (
    <article
      aria-label={journeys.title}
      data-slot="planner-panel"
      className="card-surface pointer-events-auto flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <StandaloneOnly>
        <div className="flex min-h-target shrink-0 items-center justify-between gap-2 pt-2 pr-1 pl-4">
          <h2 className="type-title m-0 truncate">{journeys.title}</h2>
          <IconButton label={journeys.close} variant="secondary" onClick={closeToEntry}>
            <CloseIcon aria-hidden="true" />
          </IconButton>
        </div>
      </StandaloneOnly>
      <div
        data-slot="planner-scroll"
        className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain pt-1 pb-4"
      >
        <PlannerForm />
        <JourneyResults />
      </div>
    </article>
  );
}
