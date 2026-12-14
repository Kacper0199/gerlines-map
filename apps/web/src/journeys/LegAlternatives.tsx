import { useJourneysCopy } from "@gerlines/i18n/journeys";
import { useFormatters } from "@gerlines/i18n/react";
import type { TransitLeg } from "@gerlines/schema/journeys";
import { Button, Skeleton } from "@gerlines/ui";
import { ArrowRightIcon, ChevronDownIcon } from "@gerlines/ui/icons";
import { useId } from "react";
import { LineBadge, legKey, useLegTitles } from "./LegBar.tsx";
import { PlatformChip, Time } from "./parts.tsx";
import { usePlannerStore } from "./planner-store.ts";

function AlternativeRow({ leg }: { leg: TransitLeg }) {
  const copy = useJourneysCopy();
  const { clock } = useFormatters();
  const titles = useLegTitles();
  const take = usePlannerStore((state) => state.takeAlternative);
  return (
    <li>
      <button
        type="button"
        data-slot="leg-alternative"
        onClick={() => take(leg)}
        className="focus-ring flex min-h-target w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-2 py-1.5 text-left hover:bg-raised-hover active:bg-raised-active"
      >
        <span className="sr-only">{copy.journeys.othersTake(titles(leg).title)}</span>
        <Time
          time={leg.departure}
          scheduled={leg.scheduledDeparture}
          clock={clock}
          label={copy.journeys.departure}
        />
        <ArrowRightIcon aria-hidden="true" className="size-4 shrink-0 text-ink-muted" />
        <Time
          time={leg.arrival}
          scheduled={leg.scheduledArrival}
          clock={clock}
          label={copy.journeys.arrival}
        />
        <LineBadge leg={leg} />
        <span className="ml-auto">
          <PlatformChip track={leg.from.track} scheduledTrack={leg.from.scheduledTrack} />
        </span>
      </button>
    </li>
  );
}

function AlternativesBody({ status, legs }: { status: string; legs: readonly TransitLeg[] }) {
  const { journeys } = useJourneysCopy();
  if (status === "loading") {
    return (
      <div className="flex flex-col gap-2 p-2">
        <span className="sr-only">{journeys.othersLoading}</span>
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-5 w-36" />
      </div>
    );
  }
  if (status === "error" || legs.length === 0) {
    return (
      <p className="type-caption m-0 px-2 py-2 text-ink-muted">
        {status === "error" ? journeys.errors.unavailable : journeys.othersNone}
      </p>
    );
  }
  return (
    <ul className="m-0 flex list-none flex-col p-0">
      {legs.map((leg) => (
        <AlternativeRow key={legKey(leg)} leg={leg} />
      ))}
    </ul>
  );
}

/** Other direct trains for one leg that still reach the trains around it; picking one rebuilds the journey with it. */
export function LegAlternatives({ journeyId, legIndex }: { journeyId: string; legIndex: number }) {
  const { journeys } = useJourneysCopy();
  const shown = usePlannerStore((state) =>
    state.alternatives?.journeyId === journeyId && state.alternatives.legIndex === legIndex
      ? state.alternatives
      : null,
  );
  const find = usePlannerStore((state) => state.findAlternatives);
  const close = usePlannerStore((state) => state.closeAlternatives);
  const listId = useId();
  return (
    <div className="flex w-full flex-col gap-1">
      <Button
        variant="quiet"
        aria-expanded={shown !== null}
        aria-controls={listId}
        className="-ml-3 self-start"
        onClick={() => (shown ? close() : void find(journeyId, legIndex))}
      >
        {journeys.others}
        <ChevronDownIcon aria-hidden="true" className={shown ? "size-4 rotate-180" : "size-4"} />
      </Button>
      <div id={listId} role="status" className={shown ? "rounded-xl bg-platter p-1" : undefined}>
        {shown ? <AlternativesBody status={shown.status} legs={shown.legs} /> : null}
      </div>
    </div>
  );
}
