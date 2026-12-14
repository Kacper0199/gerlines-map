import { useJourneysCopy } from "@gerlines/i18n/journeys";
import { IconButton } from "@gerlines/ui";
import { CloseIcon } from "@gerlines/ui/icons";
import { useEscape } from "../hooks/use-escape.ts";
import { closeJourneyDetails } from "./close-details.ts";
import { JourneyDetail } from "./JourneyDetail.tsx";
import { selectedJourney, usePlannerStore } from "./planner-store.ts";

/** The shown journey in its own card beside the side panel, so its list stays in reach; Escape closes the card first. */
export function JourneyDetailsCard() {
  const { journeys } = useJourneysCopy();
  const journey = usePlannerStore(selectedJourney);
  useEscape(closeJourneyDetails, journey !== null);
  if (journey === null) return null;
  return (
    <aside
      aria-label={journeys.details}
      data-slot="journey-details-card"
      className="card-surface card-enter pointer-events-auto flex max-h-full min-h-0 w-full flex-col overflow-hidden"
    >
      <div className="flex min-h-14 shrink-0 items-center justify-between pt-2 pr-3 pb-1 pl-4">
        <h2 className="type-title m-0 truncate">{journeys.details}</h2>
        <IconButton label={journeys.detailsClose} variant="secondary" onClick={closeJourneyDetails}>
          <CloseIcon size={20} />
        </IconButton>
      </div>
      <div className="min-h-0 overflow-y-auto overscroll-contain px-4 pb-4">
        <JourneyDetail key={journey.id} journey={journey} headed />
      </div>
    </aside>
  );
}
