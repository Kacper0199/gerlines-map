import { useJourneysCopy } from "@gerlines/i18n/journeys";
import { Button, cn, Segmented } from "@gerlines/ui";
import { AlertIcon, ClockIcon, SearchIcon, SwapIcon } from "@gerlines/ui/icons";
import { type FormEvent, useId, useState } from "react";
import { useShownTime } from "../layers/shown-time.ts";
import { usePlaybackStore } from "../playback/store.ts";
import { berlinLocalOf } from "./berlin-time.ts";
import { DayPicker } from "./DayPicker.tsx";
import { PlannerOptions } from "./PlannerOptions.tsx";
import {
  type FormProblem,
  formChanged,
  type PlannerStation,
  usePlannerStore,
} from "./planner-store.ts";
import { clockOf, dayOf, parseClock, withClock, withDay } from "./planner-time.ts";
import { PLANNER_PRESETS } from "./planner-url.ts";
import { StationField } from "./StationField.tsx";

const MINUTE_MS = 60_000;
const CLOCK_PROBLEM_ID = "planner-clock-problem";

/** A raised pill that holds a value, in the look of the choice menus of the statistics. */
const VALUE_PILL =
  "focus-ring control-ring inline-flex h-target min-w-0 items-center gap-1.5 rounded-pill bg-raised font-semibold text-[13px] text-ink transition-colors hover:bg-raised-hover data-popup-open:bg-raised-active";

function useProblemText(problem: FormProblem | null): string | null {
  const { journeys } = useJourneysCopy();
  switch (problem) {
    case "stations":
      return journeys.needStations;
    case "same":
      return journeys.sameStation;
    case "via":
      return journeys.viaSame;
    case "categories":
      return journeys.categoryNone;
    default:
      return null;
  }
}

/** Says under its field when a chosen station is not in the journey timetable. */
export function useNoStopText(): (station: PlannerStation | null) => string | null {
  const { journeys } = useJourneysCopy();
  const problem = usePlannerStore((state) => state.problem);
  return (station) =>
    problem === "noStopId" && station !== null && station.stopId === null
      ? journeys.noStopId(station.name)
      : null;
}

/** What is wrong with the form, in the error tone with the warning glyph, under the place it is about. */
function ProblemLine({ text, id }: { text: string | null; id?: string }) {
  return (
    <p
      id={id}
      role="alert"
      data-slot="planner-problem"
      className={
        text ? "m-0 flex items-start gap-1.5 px-1 text-[13px] text-error leading-[1.35]" : "sr-only"
      }
    >
      {text ? <AlertIcon aria-hidden="true" className="mt-px size-4 shrink-0" /> : null}
      {text ?? ""}
    </p>
  );
}

/** Enter that took the last missing station asks for the journeys, as Enter in a filled form does. */
function searchWhenBothChosen(input: HTMLInputElement): void {
  const { from, to } = usePlannerStore.getState();
  if (from !== null && to !== null) input.form?.requestSubmit();
}

/**
 * From and To on one platter, joined by the line of the journey, with the swap between them. A missing or doubled
 * station rings the whole platter once and says why under it; the swap steps aside while a list of stations is open.
 */
function Ends({ problemText }: { problemText: string | null }) {
  const copy = useJourneysCopy();
  const from = usePlannerStore((state) => state.from);
  const to = usePlannerStore((state) => state.to);
  const problem = usePlannerStore((state) => state.problem);
  const setFrom = usePlannerStore((state) => state.setFrom);
  const setTo = usePlannerStore((state) => state.setTo);
  const swap = usePlannerStore((state) => state.swap);
  const noStop = useNoStopText();
  const missing = problem === "stations" && (from === null || to === null);
  const same = problem === "same" && from !== null && from.id === to?.id;
  const flawed = missing || same;
  return (
    <div className="flex flex-col gap-1.5">
      <div
        data-slot="planner-ends"
        data-invalid={flawed || undefined}
        className={cn(
          "relative flex flex-col rounded-2xl bg-platter py-1 outline-focus -outline-offset-2",
          "not-has-[[data-slot=station-list][data-open]]:has-[input:focus-visible]:outline-2 data-invalid:outline-error",
          "data-invalid:not-has-[[data-slot=station-list][data-open]]:not-has-[input:focus-visible]:shadow-[inset_0_0_0_1.5px_var(--gl-error)]",
          "[&:has([data-slot=station-list][data-open])_[data-slot=planner-swap]]:invisible",
        )}
      >
        <StationField
          label={copy.journeys.from}
          placeholder={copy.journeys.fromPlaceholder}
          mark="from"
          value={from}
          onTaken={searchWhenBothChosen}
          onChange={setFrom}
          invalid={missing && from === null}
          ring={false}
          error={noStop(from)}
        />
        <span aria-hidden="true" className="mr-14 ml-10 h-px bg-hairline" />
        <StationField
          label={copy.journeys.to}
          placeholder={copy.journeys.toPlaceholder}
          mark="to"
          value={to}
          onTaken={searchWhenBothChosen}
          onChange={setTo}
          invalid={(missing && to === null) || same}
          ring={false}
          error={noStop(to)}
        />
        <Button
          type="button"
          variant="secondary"
          size="icon"
          data-slot="planner-swap"
          aria-label={copy.journeys.swap}
          onClick={swap}
          className="absolute top-1/2 right-2 z-10 -translate-y-1/2 shadow-thumb"
        >
          <SwapIcon aria-hidden="true" />
        </Button>
      </div>
      {flawed ? <ProblemLine text={problemText} /> : null}
    </div>
  );
}

/**
 * The time of day as a typed pill in the numbers face: 17:45, 1745 and 9 are read. A time it cannot read rings the pill,
 * is said under the row and keeps Find journeys from searching until it is corrected or Escape restores the last one.
 */
function ClockField({
  local,
  onChoose,
  invalid,
  onInvalid,
}: {
  local: string;
  onChoose: (clock: string) => void;
  invalid: boolean;
  onInvalid: (invalid: boolean) => void;
}) {
  const { journeys } = useJourneysCopy();
  const [draft, setDraft] = useState<string | null>(null);
  const id = useId();
  const commit = () => {
    if (draft === null) return;
    const clock = parseClock(draft);
    if (clock === null) {
      const typed = draft.trim() !== "";
      onInvalid(typed);
      if (!typed) setDraft(null);
      return;
    }
    setDraft(null);
    onInvalid(false);
    if (clock !== clockOf(local)) onChoose(clock);
  };
  return (
    <span className="relative flex shrink-0 items-center">
      <label htmlFor={id} className="sr-only">
        {journeys.clock}
      </label>
      <ClockIcon
        aria-hidden="true"
        className="pointer-events-none absolute left-3.5 z-10 size-4 text-ink-muted"
      />
      <input
        id={id}
        data-slot="planner-clock"
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        maxLength={5}
        value={draft ?? clockOf(local)}
        aria-invalid={invalid || undefined}
        aria-errormessage={invalid ? CLOCK_PROBLEM_ID : undefined}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape" && draft !== null) {
            event.preventDefault();
            setDraft(null);
            onInvalid(false);
          }
        }}
        className={cn(
          invalid ? VALUE_PILL.replace("control-ring ", "") : VALUE_PILL,
          "num w-[6.5rem] cursor-text pr-3 pl-10 text-[15px] outline-none focus-visible:outline-2 focus-visible:outline-(--gl-focus) focus-visible:outline-offset-2 focus-visible:outline-solid",
          invalid && "shadow-[inset_0_0_0_1.5px_var(--gl-error)]",
        )}
      />
    </span>
  );
}

/** Depart or arrive, and the Berlin day and time: the map's own until one is chosen, so a recorded day plans on its day. */
function TimeRow({
  clockInvalid,
  onClockInvalid,
}: {
  clockInvalid: boolean;
  onClockInvalid: (invalid: boolean) => void;
}) {
  const copy = useJourneysCopy();
  const time = usePlannerStore((state) => state.time);
  const arriveBy = usePlannerStore((state) => state.arriveBy);
  const setTime = usePlannerStore((state) => state.setTime);
  const setArriveBy = usePlannerStore((state) => state.setArriveBy);
  const refresh = usePlannerStore((state) => state.refresh);
  const playback = usePlaybackStore((state) => state.state !== null);
  const shown = useShownTime(MINUTE_MS);
  const mapLocal = berlinLocalOf(shown ?? Date.now());
  const local = time ?? mapLocal;
  return (
    <div className="flex flex-col gap-2">
      <Segmented
        label={copy.journeys.timeMode}
        value={arriveBy ? "arrive" : "depart"}
        onValueChange={(value) => {
          setArriveBy(value === "arrive");
          void refresh();
        }}
        options={[
          { value: "depart", label: copy.journeys.depart },
          { value: "arrive", label: copy.journeys.arrive },
        ]}
      />
      <fieldset className="m-0 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0">
        <legend className="sr-only">{copy.journeys.time}</legend>
        <DayPicker
          day={dayOf(local)}
          today={dayOf(mapLocal)}
          onChoose={(day) => setTime(withDay(local, day))}
          className="flex-auto"
        />
        <ClockField
          local={local}
          onChoose={(clock) => setTime(withClock(local, clock))}
          invalid={clockInvalid}
          onInvalid={onClockInvalid}
        />
        <Button
          type="button"
          variant={time === null ? "secondary" : "quiet"}
          aria-pressed={time === null}
          onClick={() => {
            setTime(null);
            onClockInvalid(false);
            void refresh();
          }}
          className="control-ring shrink-0"
        >
          {playback ? copy.journeys.mapTime : copy.journeys.now}
        </Button>
      </fieldset>
      {clockInvalid ? (
        <ProblemLine id={CLOCK_PROBLEM_ID} text={copy.journeys.clockInvalid} />
      ) : null}
    </div>
  );
}

function PresetRow() {
  const { journeys } = useJourneysCopy();
  const preset = usePlannerStore((state) => state.preset);
  const setPreset = usePlannerStore((state) => state.setPreset);
  const refresh = usePlannerStore((state) => state.refresh);
  return (
    <Segmented
      label={journeys.preset}
      value={preset}
      onValueChange={(value) => {
        setPreset(value);
        void refresh();
      }}
      options={PLANNER_PRESETS.map((item) => ({ value: item, label: journeys.presets[item] }))}
      className="[&>label]:flex-auto [&>label]:px-2"
    />
  );
}

/**
 * The search form. A changed option searches again at once; changed stations or a changed time wait for Find journeys,
 * which shows whenever the form asks for something else than the journeys under it answer.
 */
export function PlannerForm() {
  const copy = useJourneysCopy();
  const problem = usePlannerStore((state) => state.problem);
  const loading = usePlannerStore((state) => state.results.status === "loading");
  const changed = usePlannerStore(formChanged);
  const search = usePlannerStore((state) => state.search);
  const problemText = useProblemText(problem);
  const [clockInvalid, setClockInvalid] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const clock = form.querySelector<HTMLInputElement>("[data-slot=planner-clock]");
    if (clock && parseClock(clock.value) === null) {
      setClockInvalid(true);
      clock.focus();
      return;
    }
    await search();
    if (usePlannerStore.getState().problem === "stations") {
      const empty = [
        ...form.querySelectorAll<HTMLInputElement>("[data-slot=planner-ends] input"),
      ].find((field) => field.value.trim() === "");
      empty?.focus();
    }
  };

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-3 px-4"
      data-slot="planner-form"
      noValidate
    >
      <Ends problemText={problemText} />
      <TimeRow clockInvalid={clockInvalid} onClockInvalid={setClockInvalid} />
      <PresetRow />
      <PlannerOptions forceFilters={problem === "categories"} />
      {problem === "stations" || problem === "same" ? null : <ProblemLine text={problemText} />}
      {changed || loading ? (
        <Button type="submit" variant="solid" loading={loading} className="self-stretch">
          <SearchIcon aria-hidden="true" />
          {loading ? copy.journeys.searching : copy.journeys.search}
        </Button>
      ) : null}
    </form>
  );
}
