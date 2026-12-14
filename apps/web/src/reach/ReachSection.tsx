import { useJourneysCopy } from "@gerlines/i18n/journeys";
import { useReachCopy } from "@gerlines/i18n/reach";
import { useCopy, useFormatters } from "@gerlines/i18n/react";
import {
  REACH_MAX_MINUTES,
  REACH_STEP_MS,
  type ReachResponse,
  reachDeparture,
} from "@gerlines/schema/reach";
import { Button, cn, InfoTip, Skeleton, StateMessage } from "@gerlines/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { TimeUnknown } from "../board/TimeUnknown.tsx";
import { useBoardClock } from "../board/use-board-clock.ts";
import { formatChanges, formatDuration } from "../journeys/format.ts";
import { MixedText } from "../journeys/parts.tsx";
import { journeyStopIdOf } from "../journeys/planner-address.ts";
import { useTimedAnswer } from "../layers/use-timed-answer.ts";
import { type StationSelection, usePlaceStore } from "../state/place-store.ts";
import { useAppStore } from "../state/store.ts";
import { useTimeUnknownAt } from "../state/world-clock.ts";
import { openReachJourney } from "./open-journey.ts";
import { farthest, perHour, REACH_COLOURS, REACH_HOURS, reachBox, within } from "./reach-model.ts";
import { REACH_START_MINUTES, REACH_STEP_MINUTES } from "./steps.ts";
import { useReachStore } from "./store.ts";

const FARTHEST_SHOWN = 5;
const GROW_MS = 900;

function useReachAnswer(station: StationSelection) {
  const clock = useBoardClock(REACH_STEP_MS / 15);
  const departAt = clock === null ? null : reachDeparture(clock);
  const stopId = journeyStopIdOf(station);
  const held = useTimedAnswer<ReachResponse>(
    departAt === null || stopId === null
      ? null
      : `/api/v1/reach?from=${encodeURIComponent(stopId)}&at=${new Date(departAt).toISOString()}`,
    ["from", "departAt", "maxMinutes", "stations"],
  );
  const { answer } = held;
  useEffect(() => useReachStore.getState().setAnswer(answer), [answer]);
  return { ...held, timeUnknown: useTimeUnknownAt(clock) };
}

/** On the first answer the camera takes in the whole reach and its edge grows out from the station, once. */
function useFirstGrowth(station: StationSelection, answer: ReachResponse | null): void {
  const grown = useRef(false);
  useEffect(() => {
    if (grown.current || answer === null || answer.stations.length === 0) return;
    grown.current = true;
    const { minutes: asked, setMinutes } = useReachStore.getState();
    const target = Math.min(asked || REACH_START_MINUTES, answer.maxMinutes);
    usePlaceStore.getState().requestCamera({
      kind: "box",
      bbox: reachBox(station, answer.stations),
      overSheet: true,
    });
    if (asked > 0 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setMinutes(target);
      return;
    }
    const started = performance.now();
    let frame = 0;
    let last = 0;
    const grow = (now: number) => {
      const held = useReachStore.getState().minutes;
      if (last !== 0 && held !== last) return;
      const share = Math.min(1, Math.max(0, now - started) / GROW_MS);
      last = Math.max(1, Math.round(target * (1 - (1 - share) ** 3)));
      setMinutes(last);
      if (share < 1) frame = requestAnimationFrame(grow);
    };
    frame = requestAnimationFrame(grow);
    return () => {
      cancelAnimationFrame(frame);
      if (last < target && useReachStore.getState().minutes === last) setMinutes(target);
    };
  }, [station, answer]);
}

function Legend({ answer, minutes }: { answer: ReachResponse; minutes: number }) {
  const copy = useReachCopy();
  const { count } = useFormatters();
  const theme = useAppStore((state) => state.theme);
  const counts = useMemo(
    () => perHour(within(answer.stations, minutes)),
    [answer.stations, minutes],
  );
  return (
    <ol data-slot="reach-legend" className="m-0 grid list-none grid-cols-6 gap-0.5 p-0">
      {Array.from({ length: REACH_HOURS }, (_, hour) => {
        const shown = minutes > hour * 60 && answer.maxMinutes > hour * 60;
        return (
          <li key={REACH_COLOURS.dark[hour]} className="flex min-w-0 flex-col gap-1">
            <span
              aria-hidden="true"
              className={cn("h-2.5 rounded-[3px]", !shown && "opacity-25")}
              style={{ backgroundColor: REACH_COLOURS[theme][hour] }}
            />
            <span className="type-caption text-ink-muted">{copy.hours(hour + 1)}</span>
            <span className="num text-[13px] text-ink">
              {shown ? count(counts[hour] ?? 0) : ""}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Farthest({
  station,
  answer,
  minutes,
}: {
  station: StationSelection;
  answer: ReachResponse;
  minutes: number;
}) {
  const copy = useReachCopy();
  const { journeys } = useJourneysCopy();
  const { count } = useFormatters();
  const [failed, setFailed] = useState(false);
  const far = useMemo(
    () => farthest(station, within(answer.stations, minutes), FARTHEST_SHOWN),
    [station, answer.stations, minutes],
  );
  if (far.length === 0) return null;
  return (
    <section className="flex flex-col gap-1">
      <h3 className="type-label m-0 text-ink-muted">{copy.farthest}</h3>
      <ul className="m-0 flex list-none flex-col rounded-2xl bg-platter p-0.5">
        {far.map(({ station: [id, name, , , time, changes], km }) => {
          const duration = formatDuration(journeys, time * 60);
          const changed = formatChanges(journeys, changes);
          return (
            <li key={id}>
              <button
                type="button"
                className="focus-ring press-row flex min-h-target w-full cursor-pointer items-center justify-between gap-3 rounded-[14px] px-3 py-2 text-left hover:bg-raised-hover"
                onClick={async () => setFailed(!(await openReachJourney(id)))}
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-semibold text-[15px] text-ink">{name}</span>
                  <span className="type-caption text-ink-muted">
                    {copy.km(count(Math.round(km)))}
                  </span>
                </span>
                <span className="flex shrink-0 flex-col items-end">
                  <span className="num text-[15px] text-ink">{duration}</span>
                  <span className="type-caption text-ink-muted">{changed}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p role="status" className="type-caption m-0 text-ink empty:hidden">
        {failed ? copy.journeyFailed : ""}
      </p>
    </section>
  );
}

/** How far trains take a traveller from the station at the instant the map shows, with the edge on a slider. */
export function ReachSection({ station }: { station: StationSelection }) {
  const copy = useReachCopy();
  const { journeys } = useJourneysCopy();
  const { clock } = useFormatters();
  const minutes = useReachStore((state) => state.minutes);
  const setMinutes = useReachStore((state) => state.setMinutes);
  const { search } = useCopy();
  const { phase, answer, retry, timeUnknown } = useReachAnswer(station);
  useFirstGrowth(station, answer);
  const reached = useMemo(
    () => (answer ? within(answer.stations, minutes).length : 0),
    [answer, minutes],
  );
  if (answer === null) {
    if (timeUnknown) return <TimeUnknown />;
    return phase === "error" ? (
      <StateMessage
        kind="error"
        title={copy.failed}
        action={
          <Button variant="secondary" onClick={retry}>
            {search.retry}
          </Button>
        }
      />
    ) : (
      <div role="status" aria-label={copy.loading}>
        <Skeleton className="h-64 rounded-2xl" />
      </div>
    );
  }
  if (answer.stations.length === 0) {
    return <StateMessage kind="empty" title={copy.none} />;
  }
  const duration = formatDuration(journeys, minutes * 60);
  return (
    <div data-slot="reach" className="flex flex-col gap-4">
      <div className="flex flex-col gap-0.5">
        <p className="m-0 flex items-center gap-1.5 font-semibold text-[28px] text-ink leading-tight">
          <MixedText text={copy.count(reached)} />
          <InfoTip label={copy.about} align="start">
            {copy.hint} {copy.changeTime}
          </InfoTip>
        </p>
        <p className="m-0 text-[15px] text-ink-muted">{copy.within(duration)}</p>
      </div>
      <div className="flex flex-col gap-1">
        <input
          type="range"
          aria-label={copy.slider}
          aria-valuetext={duration}
          min={0}
          max={REACH_MAX_MINUTES}
          step={REACH_STEP_MINUTES}
          value={minutes}
          className="focus-ring h-target w-full cursor-pointer accent-(--gl-ink)"
          onChange={(event) =>
            setMinutes(
              Math.min(answer.maxMinutes, Math.max(REACH_STEP_MINUTES, Number(event.target.value))),
            )
          }
        />
        <Legend answer={answer} minutes={minutes} />
      </div>
      {answer.maxMinutes < REACH_MAX_MINUTES ? (
        <p className="m-0 text-[13px] text-ink">
          {copy.limited(formatDuration(journeys, answer.maxMinutes * 60))}
        </p>
      ) : null}
      <Farthest station={station} answer={answer} minutes={minutes} />
      <p className="type-caption m-0 text-ink-muted">
        {copy.leaving(clock(Date.parse(answer.departAt)))}
      </p>
    </div>
  );
}
