import { useJourneysCopy } from "@gerlines/i18n/journeys";
import { useFormatters, useLocale } from "@gerlines/i18n/react";
import { type Connection, type ConnectionState, connectionOf } from "@gerlines/schema/connection";
import type { Journey, JourneyStop, JourneyVia, TransitLeg } from "@gerlines/schema/journeys";
import { Button, ClockText, cn } from "@gerlines/ui";
import { AlertIcon, ArrowRightIcon, TrainIcon, TransferIcon, WalkIcon } from "@gerlines/ui/icons";
import { type ReactNode, useEffect } from "react";
import { requestCardFocus } from "../a11y/card-focus.ts";
import { useShownTime } from "../layers/shown-time.ts";
import { usePlaybackStore } from "../playback/store.ts";
import { usePlaceStore } from "../state/place-store.ts";
import { useAppStore } from "../state/store.ts";
import { formatChanges, formatDuration, formatWeekday } from "./format.ts";
import { type DetailItem, delayMinutes, detailItems, liveRunOf } from "./journey-view.ts";
import { LegAlternatives } from "./LegAlternatives.tsx";
import { DetailLegBar, LineBadge, legKey, useLegTitles, useShortNames } from "./LegBar.tsx";
import { legColour } from "./leg-colour.ts";
import { hasSwappableLegs } from "./leg-swaps.ts";
import {
  DelayPill,
  MixedText,
  PlatformChip,
  ReliabilityLine,
  Time,
  walkMinutes,
} from "./parts.tsx";
import { usePlannerStore } from "./planner-store.ts";
import { TransferChanceNote } from "./TransferChance.tsx";
import { TRANSFER_CHANCE_SLOT, transferQuestion } from "./transfer-chance.ts";

/** Realtime older than this at the map's instant is named as older data. */
const LIVE_OLD_S = 1_800;

const LIVE_STEP_MS = 30_000;
const GRID = "grid grid-cols-[3.5rem_1.25rem_minmax(0,1fr)] gap-x-2";

interface RailPart {
  readonly colour: string | null;
  readonly hollow?: boolean;
}

/** The line diagram between the times and the names: solid in the train's colour, dotted through a change. */
function Rail({ above, below, node }: { above?: RailPart; below?: RailPart; node?: string }) {
  const half = (part: RailPart | undefined, place: string) => {
    if (!part) return null;
    if (part.colour === null) {
      return (
        <span
          className={cn(
            "absolute left-1/2 w-0 -translate-x-px border-ink-muted border-l-2 border-dotted",
            place,
          )}
        />
      );
    }
    return (
      <span
        className={cn("absolute left-1/2 w-1.5 -translate-x-1/2", place)}
        style={
          part.hollow
            ? { borderInline: `2px solid ${part.colour}` }
            : { backgroundColor: part.colour }
        }
      />
    );
  };
  return (
    <span aria-hidden="true" className="relative self-stretch">
      {node === undefined ? (
        half(below ?? above, "inset-y-0")
      ) : (
        <>
          {half(above, "top-0 h-3")}
          {half(below, "top-3 bottom-0")}
          <span className="absolute top-1 left-1/2 size-4 -translate-x-1/2 rounded-full border-[3px] border-ink bg-surface" />
        </>
      )}
    </span>
  );
}

function StopRow({
  stop,
  time,
  scheduled,
  label,
  above,
  below,
}: {
  stop: JourneyStop;
  time: string;
  scheduled: string;
  label: string;
  above?: RailPart;
  below?: RailPart;
}) {
  const { clock } = useFormatters();
  return (
    <div className={GRID}>
      <Time time={time} scheduled={scheduled} clock={clock} label={label} className="pt-0.5 pb-1" />
      <Rail {...(above ? { above } : {})} {...(below ? { below } : {})} node="stop" />
      <div className="flex items-start justify-between gap-2 pb-1">
        <span
          className={cn(
            "type-body-strong wrap-break-word min-w-0",
            stop.cancelled && "text-ink-muted line-through",
          )}
        >
          {stop.name}
        </span>
        <PlatformChip track={stop.track} scheduledTrack={stop.scheduledTrack} />
      </div>
    </div>
  );
}

/** Opens the live train card of a leg whose train runs at the shown instant; none in a playback, whose cards know no trip. */
function LiveTrainLink({ leg }: { leg: TransitLeg }) {
  const copy = useJourneysCopy();
  const shown = useShownTime(LIVE_STEP_MS);
  const playback = usePlaybackStore((store) => store.state !== null);
  const run = shown === null || playback ? null : liveRunOf(leg, shown);
  if (run === null) return null;
  return (
    <Button
      variant="secondary"
      onClick={() => {
        usePlaceStore.getState().selectStation(null);
        requestCardFocus(run.tripInstanceId);
        useAppStore.getState().select(run.tripInstanceId);
      }}
    >
      <TrainIcon aria-hidden="true" />
      {copy.journeys.liveTrain}
    </Button>
  );
}

function inTrainVisits(journey: Journey, leg: TransitLeg): JourneyVia[] {
  return (journey.via ?? []).filter(
    (visit) =>
      visit.found &&
      visit.inTrain === true &&
      visit.arrival !== null &&
      visit.arrival > leg.departure &&
      visit.arrival < leg.arrival,
  );
}

function TrainFacts({ journey, leg, index }: { journey: Journey; leg: TransitLeg; index: number }) {
  const copy = useJourneysCopy();
  const { clock } = useFormatters();
  const name = useLegTitles()(leg);
  const badge = useShortNames()(leg);
  const title = name.title === badge ? null : name.title;
  const facts = [title, name.detail, leg.operator].filter((fact): fact is string => Boolean(fact));
  return (
    <div className="flex min-w-0 flex-col items-start gap-1 pt-1 pb-4">
      <span className="flex flex-wrap items-center gap-2">
        <LineBadge leg={leg} />
        {leg.headsign ? (
          <span className="type-body text-ink">{copy.journeys.towards(leg.headsign)}</span>
        ) : null}
        <DelayPill
          minutes={delayMinutes(leg.departure, leg.scheduledDeparture)}
          label={copy.train.delay}
        />
      </span>
      {leg.replacementBus ? (
        <span className="type-caption font-semibold text-ink">{copy.journeys.replacementBus}</span>
      ) : null}
      <span className="type-caption wrap-break-word text-ink-muted">{facts.join(", ")}</span>
      {leg.cancelled ? (
        <span className="rounded-pill border border-delay-major-text px-2 py-0.5 font-semibold text-[13px] text-delay-major-text">
          {copy.journeys.cancelled}
        </span>
      ) : (
        <span className="type-caption flex flex-wrap gap-x-3 text-ink-muted">
          <MixedText text={formatDuration(copy.journeys, leg.durationS)} />
          {leg.live ? (
            <MixedText
              text={(leg.live.ageSeconds > LIVE_OLD_S
                ? copy.journeys.liveOlder
                : copy.journeys.liveAsOf)(clock(Date.parse(leg.live.knownAt)))}
            />
          ) : null}
          {leg.realtime ? null : <span>{copy.journeys.timetableOnly}</span>}
        </span>
      )}
      {inTrainVisits(journey, leg).map((visit) => (
        <span key={visit.stopId} className="type-caption text-ink">
          {copy.journeys.viaInTrain(visit.name ?? "", clock(Date.parse(visit.arrival as string)))}
        </span>
      ))}
      <ReliabilityLine legs={{ legs: [leg] }} />
      <LiveTrainLink leg={leg} />
      {hasSwappableLegs(journey) ? (
        <LegAlternatives journeyId={journey.id} legIndex={index} />
      ) : null}
    </div>
  );
}

function TrainItem({ journey, leg, index }: { journey: Journey; leg: TransitLeg; index: number }) {
  const copy = useJourneysCopy();
  const theme = useAppStore((state) => state.theme);
  const setHoveredLeg = usePlannerStore((state) => state.setHoveredLeg);
  useEffect(
    () => () => {
      const held = usePlannerStore.getState();
      if (held.hoveredLeg === index) held.setHoveredLeg(null);
    },
    [index],
  );
  const rail: RailPart = {
    colour: legColour(leg.category, theme),
    hollow: leg.category === "night",
  };
  const changes = index > 0 && journey.legs.slice(0, index).some((item) => item.kind === "transit");
  const goesOn = journey.legs.slice(index + 1).some((item) => item.kind === "transit");
  return (
    <li
      data-slot="journey-train"
      onPointerEnter={() => setHoveredLeg(index)}
      onPointerLeave={() => setHoveredLeg(null)}
    >
      <StopRow
        stop={leg.from}
        time={leg.departure}
        scheduled={leg.scheduledDeparture}
        label={copy.journeys.departure}
        {...(changes ? { above: { colour: null } } : {})}
        below={rail}
      />
      <div className={GRID}>
        <span />
        <Rail below={rail} />
        <TrainFacts journey={journey} leg={leg} index={index} />
      </div>
      <StopRow
        stop={leg.to}
        time={leg.arrival}
        scheduled={leg.scheduledArrival}
        label={copy.journeys.arrival}
        above={rail}
        {...(goesOn ? { below: { colour: null } } : {})}
      />
    </li>
  );
}

function useWalkText(item: Extract<DetailItem, { kind: "change" }>): string | null {
  const { journeys } = useJourneysCopy();
  const { arrive, depart, walk } = item;
  if (walk === null) return null;
  const minutes = walkMinutes(walk.durationS);
  if (arrive.to.name !== depart.from.name) return journeys.walkTo(minutes, depart.from.name);
  return arrive.to.track && depart.from.track && arrive.to.track !== depart.from.track
    ? journeys.walkPlatforms(minutes, arrive.to.track, depart.from.track)
    : journeys.walk(minutes);
}

function Band({
  children,
  tight = false,
  state,
}: {
  children: ReactNode;
  tight?: boolean;
  state?: ConnectionState;
}) {
  return (
    <li
      data-slot="journey-change"
      data-tight={tight || undefined}
      data-state={state}
      className={cn(GRID, "-mx-2 rounded-xl bg-platter px-2")}
    >
      <span />
      <Rail below={{ colour: null }} />
      <div className="flex min-w-0 flex-col gap-1 py-3">{children}</div>
    </li>
  );
}

/** The chance from past days is asked only where no delay of the day is known: a known one is a fact. */
function questionOf({ arrive, depart, walk }: Extract<DetailItem, { kind: "change" }>) {
  return connectionOf(arrive, depart, walk).state === "planned"
    ? transferQuestion(arrive, depart)
    : null;
}

/** A change in words: its minutes by the times known now, or that it is missed and by how much. */
function changeText(
  copy: ReturnType<typeof useJourneysCopy>["journeys"],
  depart: TransitLeg,
  { state, bufferS, bothKnown }: Connection,
): string {
  if (state === "cancelled") return copy.changeCancelled;
  if (depart.staySeated) return copy.staySeated;
  if (state === "missed") {
    const late = formatDuration(copy, Math.max(1, Math.round(-bufferS / 60)) * 60);
    return bothKnown ? copy.changeMissed(late) : copy.changeMissedPlanned(late);
  }
  const duration = formatDuration(copy, Math.max(0, Math.round(bufferS / 60)) * 60);
  return state === "short" ? copy.changeShort(duration) : copy.change(duration);
}

/** The time between two trains as its own band: minutes, the walk and its platforms, a stay asked for, the chance. */
function ChangeBand({
  journey,
  item,
}: {
  journey: Journey;
  item: Extract<DetailItem, { kind: "change" }>;
}) {
  const copy = useJourneysCopy();
  const walkText = useWalkText(item);
  const { arrive, depart, walk } = item;
  const { Chance } = TRANSFER_CHANCE_SLOT;
  const connection = connectionOf(arrive, depart, walk);
  const question = Chance ? questionOf(item) : null;
  const tight =
    !depart.staySeated &&
    (["missed", "cancelled"].includes(connection.state) ||
      connection.bufferS < (walk?.durationS ?? 0));
  const visit = (journey.via ?? []).find(
    (via) =>
      via.found &&
      via.inTrain !== true &&
      (via.arrival === arrive.arrival || via.arrival === arrive.scheduledArrival),
  );
  const Mark = tight ? AlertIcon : TransferIcon;
  return (
    <Band tight={tight} state={connection.state}>
      <span
        className={cn(
          "type-body-strong inline-flex items-center gap-2",
          tight && "text-delay-major-text",
        )}
      >
        <Mark aria-hidden="true" className="size-[18px] shrink-0" />
        <MixedText text={changeText(copy.journeys, depart, connection)} />
      </span>
      {walkText && !depart.staySeated ? (
        <span className="type-caption flex items-start gap-2 text-ink-muted">
          <WalkIcon aria-hidden="true" className="size-[18px] shrink-0" />
          <MixedText text={walkText} />
        </span>
      ) : null}
      {visit && visit.stayS !== null ? (
        <span className="type-caption text-ink">
          {copy.journeys.viaStay(formatDuration(copy.journeys, visit.stayS))}
        </span>
      ) : null}
      {Chance && question ? <Chance {...question} /> : null}
    </Band>
  );
}

/** The trains and changes of a journey as a line diagram; under the pointer a train's line stands out on the map. */
export function JourneyTimeline({ journey }: { journey: Journey }) {
  const copy = useJourneysCopy();
  const items = detailItems(journey.legs);
  const questions = items.flatMap((item) =>
    item.kind === "change" ? (questionOf(item) ?? []) : [],
  );
  return (
    <>
      <ol data-slot="journey-detail" className="m-0 flex list-none flex-col p-0">
        {items.map((item) => {
          if (item.kind === "transit") {
            return (
              <TrainItem
                key={legKey(item.leg)}
                journey={journey}
                leg={item.leg}
                index={item.index}
              />
            );
          }
          if (item.kind === "change") {
            return (
              <ChangeBand key={`change|${legKey(item.depart)}`} journey={journey} item={item} />
            );
          }
          return (
            <Band key={legKey(item.leg)}>
              <span className="type-caption flex items-center gap-2 text-ink-muted">
                <WalkIcon aria-hidden="true" className="size-[18px] shrink-0" />
                <MixedText text={copy.journeys.walk(walkMinutes(item.leg.durationS))} />
              </span>
            </Band>
          );
        })}
      </ol>
      {questions.length > 0 ? <TransferChanceNote questions={questions} /> : null}
    </>
  );
}

function SwapNotice({ journey }: { journey: Journey }) {
  const { journeys } = useJourneysCopy();
  const swapped = usePlannerStore((state) => state.originals.has(journey.id));
  const restore = usePlannerStore((state) => state.restoreJourney);
  if (!swapped) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-platter py-1 pr-1 pl-3">
      <span className="type-caption text-ink">{journeys.swapped}</span>
      <Button variant="secondary" onClick={() => restore(journey.id)}>
        {journeys.restore}
      </Button>
    </div>
  );
}

/** Everything about one journey: its times and day, its ends, its trains as a proportional bar and the timeline. */
export function JourneyDetail({ journey, headed }: { journey: Journey; headed: boolean }) {
  const copy = useJourneysCopy();
  const locale = useLocale();
  const { clock } = useFormatters();
  const last = journey.legs.at(-1);
  const summary = [
    formatWeekday(locale, Date.parse(journey.departure)),
    formatDuration(copy.journeys, journey.durationS),
    formatChanges(copy.journeys, journey.transfers),
  ].join(", ");
  return (
    <div className="flex flex-col gap-3">
      {headed ? (
        <div className="flex flex-col gap-1">
          <span className="flex items-center gap-2 font-semibold text-[26px] leading-tight">
            <ClockText text={clock(Date.parse(journey.departure))} />
            <ArrowRightIcon aria-hidden="true" className="size-5 text-ink-muted" />
            <ClockText text={clock(Date.parse(journey.arrival))} />
          </span>
          <MixedText text={summary} className="type-caption text-ink-muted" />
          <span className="type-body-strong wrap-break-word">
            {journey.legs[0]?.from.name}
            <ArrowRightIcon
              aria-hidden="true"
              className="mx-1.5 inline size-4 align-[-2px] text-ink-muted"
            />
            {last?.to.name}
          </span>
        </div>
      ) : null}
      <SwapNotice journey={journey} />
      <DetailLegBar journey={journey} />
      <JourneyTimeline journey={journey} />
    </div>
  );
}
