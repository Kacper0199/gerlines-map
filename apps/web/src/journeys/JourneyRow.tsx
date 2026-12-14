import { useJourneysCopy } from "@gerlines/i18n/journeys";
import { useFormatters } from "@gerlines/i18n/react";
import { isBrokenJourney } from "@gerlines/schema/connection";
import type { Journey } from "@gerlines/schema/journeys";
import { CategoryMark, cn } from "@gerlines/ui";
import { AlertIcon, ArrowRightIcon, ChevronRightIcon } from "@gerlines/ui/icons";
import { categoryKeyOf } from "../search/result-view.ts";
import type { BarScale } from "./bar-scale.ts";
import { formatChanges, formatDuration, type JourneysCopy } from "./format.ts";
import { delayMinutes, transitLegs } from "./journey-view.ts";
import { ListLegBar, legKey, useBarNamesAll, useLegTitles } from "./LegBar.tsx";
import { DelayPill, MixedText, ReliabilityLine, Time, trackLabel } from "./parts.tsx";
import { usePlannerStore } from "./planner-store.ts";

function LegChain({ journey }: { journey: Journey }) {
  const titles = useLegTitles();
  return (
    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
      {transitLegs(journey).map((leg, index) => (
        <span key={legKey(leg)} className="inline-flex items-center gap-1.5">
          {index > 0 ? (
            <ChevronRightIcon aria-hidden="true" className="size-3.5 text-ink-muted" />
          ) : null}
          <CategoryMark category={categoryKeyOf(leg.category)} size={10} />
          <span
            className={cn("type-caption text-ink", leg.cancelled && "text-ink-muted line-through")}
          >
            {titles(leg).title}
          </span>
        </span>
      ))}
    </span>
  );
}

function tagsOf(journey: Journey, copy: JourneysCopy): string[] {
  const tags: string[] = [];
  if (journey.tags.includes("fastest")) tags.push(copy.tags.fastest);
  if (journey.tags.includes("fewestChanges") && journey.transfers > 0)
    tags.push(copy.tags.fewestChanges);
  return tags;
}

/** One journey of the list: its times, its trains on the shared scale, its changes and platform, its punctuality. */
export function JourneyRow({
  journey,
  scale,
  selected,
  onSelect,
}: {
  journey: Journey;
  scale: BarScale;
  selected: boolean;
  onSelect: () => void;
}) {
  const copy = useJourneysCopy();
  const { clock } = useFormatters();
  const namesAll = useBarNamesAll();
  const swapped = usePlannerStore((state) => state.originals.has(journey.id));
  const order = usePlannerStore((state) => state.order);
  const first = transitLegs(journey)[0];
  const last = journey.legs.at(-1);
  const broken = isBrokenJourney(journey.legs);
  const platform = first ? trackLabel(copy, first.from.track, first.from.scheduledTrack) : null;
  return (
    <button
      type="button"
      aria-pressed={selected}
      data-slot="journey-row"
      onClick={onSelect}
      className={cn(
        "focus-ring relative flex w-full scroll-mt-2 flex-col gap-2 rounded-xl px-2 py-3 text-left press-row hover:bg-raised-hover focus-visible:outline-offset-[-2px]!",
        "before:absolute before:inset-y-3 before:-left-0.5 before:w-[3px] before:rounded-pill before:bg-transparent before:transition-colors",
        selected && "bg-raised before:bg-ink hover:bg-raised",
      )}
    >
      <span className="flex items-start justify-between gap-3">
        <span className="flex items-start gap-2">
          <Time
            time={journey.departure}
            scheduled={
              journey.legs[0]?.kind === "transit" ? journey.legs[0].scheduledDeparture : null
            }
            clock={clock}
            label={copy.journeys.departure}
          />
          <ArrowRightIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-ink-muted" />
          <Time
            time={journey.arrival}
            scheduled={last?.kind === "transit" ? last.scheduledArrival : null}
            clock={clock}
            label={copy.journeys.arrival}
          />
        </span>
        <MixedText
          text={formatDuration(copy.journeys, journey.durationS)}
          className="type-body-strong whitespace-nowrap text-ink"
        />
      </span>
      <ListLegBar journey={journey} scale={scale} />
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="type-caption text-ink">
          {formatChanges(copy.journeys, journey.transfers)}
        </span>
        {broken ? (
          <span
            data-slot="journey-broken"
            className="type-caption inline-flex items-center gap-1.5 font-semibold text-delay-major-text"
          >
            <AlertIcon aria-hidden="true" className="size-4 shrink-0" />
            {copy.journeys.broken}
          </span>
        ) : null}
        {first && !first.cancelled ? (
          <DelayPill
            minutes={delayMinutes(first.departure, first.scheduledDeparture)}
            label={copy.train.delay}
          />
        ) : null}
        {platform ? <span className="type-caption text-ink-muted">{platform}</span> : null}
        <span className="ml-auto flex flex-wrap gap-1">
          {tagsOf(journey, copy.journeys).map((tag) => (
            <span
              key={tag}
              className={cn(
                "type-caption rounded-pill px-2 py-0.5 text-ink",
                selected ? "bg-raised-active" : "bg-raised",
              )}
            >
              {tag}
            </span>
          ))}
        </span>
      </span>
      <span className={namesAll(journey, scale) ? "sr-only" : undefined}>
        <LegChain journey={journey} />
      </span>
      {swapped ? <span className="type-caption text-ink">{copy.journeys.swapped}</span> : null}
      <ReliabilityLine legs={journey} quiet={order === "departure"} />
    </button>
  );
}
