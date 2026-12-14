import { useA11yCopy } from "@gerlines/i18n/a11y";
import { useJourneysCopy } from "@gerlines/i18n/journeys";
import { useCopy, useLocale } from "@gerlines/i18n/react";
import { searchLocaleFor } from "@gerlines/schema/constants";
import type { SearchStation } from "@gerlines/schema/search";
import { Button, cn, Input } from "@gerlines/ui";
import { CloseIcon } from "@gerlines/ui/icons";
import {
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { chipSummaryOf } from "../search/result-view.ts";
import { nextActive } from "../search/SearchBox.tsx";
import type { FetchLike } from "../search/search-client.ts";
import { useSearch } from "../search/use-search.ts";
import { journeyStopIdOf, plannerStationOf } from "./planner-address.ts";
import type { PlannerStation } from "./planner-store.ts";

const MAX_OPTIONS = 6;

function StationStatus({
  status,
  query,
  count,
}: {
  status: "loading" | "error" | "ready" | "idle";
  query: string;
  count: number;
}) {
  const { journeys } = useJourneysCopy();
  const { results } = useA11yCopy();
  const empty = count === 0;
  const text =
    status === "error"
      ? journeys.stationError
      : status === "loading" && empty
        ? journeys.stationLoading
        : status === "ready" && empty
          ? journeys.stationNone(query)
          : null;
  if (text === null) {
    return status === "ready" && !empty ? <span className="sr-only">{results(count)}</span> : null;
  }
  return <p className="type-body wrap-break-word px-3 py-2 text-ink-muted">{text}</p>;
}

export type StationMark = "from" | "via" | "to";

/** The stop on the line of the journey: a ring where it starts, a dot on the way, a square where it ends. */
function Mark({ mark }: { mark: StationMark }) {
  return (
    <span aria-hidden="true" className="relative grid w-4 shrink-0 place-items-center self-stretch">
      {mark === "via" ? null : (
        <span
          className={cn(
            "absolute h-1/2 border-ink-muted border-l-2 border-dotted",
            mark === "from" ? "bottom-0" : "top-0",
          )}
        />
      )}
      <span
        className={cn(
          "relative",
          mark === "from" && "size-3.5 rounded-full border-[3px] border-ink bg-surface",
          mark === "via" && "size-2.5 rounded-full bg-ink-muted",
          mark === "to" && "size-3 rounded-[3px] bg-ink",
        )}
      />
    </span>
  );
}

/** One station of the list: its name and lines, or that the journey timetable lacks it. */
function StationOption({
  id,
  station,
  active,
  onChoose,
  onPoint,
}: {
  id: string;
  station: SearchStation;
  active: boolean;
  onChoose: () => void;
  onPoint: () => void;
}) {
  const { journeys } = useJourneysCopy();
  const { search } = useCopy();
  const routable = journeyStopIdOf(station) !== null;
  const detail = routable ? chipSummaryOf(station, 4, search.linesAndMore) : journeys.stationNoStop;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: combobox pattern, the keys stay on the input
    <div
      id={id}
      role="option"
      aria-selected={active}
      aria-disabled={!routable || undefined}
      tabIndex={-1}
      onClick={onChoose}
      onMouseMove={onPoint}
      className={cn(
        "flex min-h-target cursor-pointer flex-col justify-center px-3 py-1 transition-colors active:bg-raised-active aria-disabled:cursor-not-allowed",
        active && "bg-raised shadow-[inset_3px_0_0_var(--gl-focus)]",
      )}
    >
      <span
        className={cn("type-body-strong wrap-break-word", routable ? "text-ink" : "text-ink-muted")}
      >
        {station.name}
      </span>
      {detail ? (
        <span className="type-caption wrap-break-word text-ink-muted">{detail}</span>
      ) : null}
    </div>
  );
}

/** The stations under the field, or why there are none. */
function StationList({
  id,
  expanded,
  status,
  query,
  stations,
  active,
  onChoose,
  onPoint,
}: {
  id: string;
  expanded: boolean;
  status: "loading" | "error" | "ready" | "idle";
  query: string;
  stations: readonly SearchStation[];
  active: number;
  onChoose: (station: SearchStation) => void;
  onPoint: (index: number) => void;
}) {
  const { journeys } = useJourneysCopy();
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: keeps the focus on the field while an option is pressed
    <div
      data-slot="station-list"
      data-open={expanded || undefined}
      className={cn(
        "popup-surface absolute inset-x-0 top-full z-30 mt-1 py-1",
        !expanded && "hidden",
      )}
      onMouseDown={(event) => event.preventDefault()}
    >
      <div role="status" aria-live="polite">
        {expanded ? <StationStatus status={status} query={query} count={stations.length} /> : null}
      </div>
      <div id={id} role="listbox" aria-label={journeys.stationResults}>
        {stations.map((station, index) => (
          <StationOption
            key={station.id}
            id={`${id}-${index}`}
            station={station}
            active={index === active}
            onChoose={() => onChoose(station)}
            onPoint={() => onPoint(index)}
          />
        ))}
      </div>
    </div>
  );
}

function ClearButton({ label, onClear }: { label: string; onClear: () => void }) {
  const { search } = useJourneysCopy();
  return (
    <Button
      type="button"
      variant="quiet"
      size="icon"
      aria-label={`${search.clear}, ${label}`}
      className="-mr-2"
      onClick={onClear}
    >
      <CloseIcon aria-hidden="true" className="size-4" />
    </Button>
  );
}

function useFocusOnMount(input: RefObject<HTMLInputElement | null>, wanted: boolean): void {
  const atMount = useRef(wanted);
  useEffect(() => {
    if (atMount.current) input.current?.focus();
  }, [input]);
}

/** The key code browsers give a key that an input method is still handling. */
const COMPOSING_KEY_CODE = 229;

/** What a key does in the field: move through the stations, take one or close the list; null leaves it to the page. */
function keyAction(
  key: string,
  expanded: boolean,
  count: number,
): "ArrowDown" | "ArrowUp" | "take" | "close" | null {
  if (key === "ArrowDown" || key === "ArrowUp") return count > 0 ? key : null;
  if (!expanded) return null;
  if (key === "Enter") return count > 0 ? "take" : null;
  return key === "Escape" ? "close" : null;
}

/** The option Enter takes while none is pointed at: the first the journey timetable holds, shown active. */
function shownActiveOf(
  expanded: boolean,
  active: number,
  stations: readonly SearchStation[],
): number {
  if (!expanded) return -1;
  return active >= 0 ? active : stations.findIndex((item) => journeyStopIdOf(item) !== null);
}

/** The station Enter takes: the active one, else the first the journey timetable holds. */
function pickOf(stations: readonly SearchStation[], active: number): SearchStation | undefined {
  return active >= 0 ? stations[active] : stations.find((item) => journeyStopIdOf(item) !== null);
}

/** The stations of a search answer, trains left out. */
function stationsOf(state: ReturnType<typeof useSearch>): SearchStation[] {
  if (state.status !== "ready") return [];
  return state.results
    .filter((result): result is SearchStation => result.kind === "station")
    .slice(0, MAX_OPTIONS);
}

/**
 * One station of the journey: a combobox over the station search (WP-4.7) that offers stations only.
 * Arrow keys move through them, Enter takes the active one or the first in the journey timetable,
 * Escape closes the list. A station the journey timetable lacks is listed, muted and marked.
 */
export function StationField({
  label,
  placeholder,
  mark = "from",
  value,
  onChange,
  invalid = false,
  ring = true,
  error = null,
  focusOnMount = false,
  onTaken,
  fetch,
}: {
  label: string;
  placeholder: string;
  mark?: StationMark;
  value: PlannerStation | null;
  onChange: (station: PlannerStation | null) => void;
  invalid?: boolean;
  /**
   * Rings the field for focus and, when invalid, in the error tone. Off where the platter around it carries one ring for
   * both ends: the focused field then shows a bar at its start.
   */
  ring?: boolean;
  /** Says what is wrong with the chosen station, under the field. */
  error?: string | null;
  /** For a field the visitor just asked for. */
  focusOnMount?: boolean;
  /** After Enter took a station from the list, with the field it was typed in. */
  onTaken?: (input: HTMLInputElement) => void;
  fetch?: FetchLike;
}) {
  const locale = searchLocaleFor(useLocale());
  const [text, setText] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const listId = useId();
  const inputId = useId();
  const errorId = useId();
  const input = useRef<HTMLInputElement>(null);
  useFocusOnMount(input, focusOnMount);
  const typed = text ?? value?.name ?? "";
  const state = useSearch(text ?? "", locale, 0, fetch ? { fetch } : {});
  const stations = useMemo(() => stationsOf(state), [state]);
  const expanded = open && text !== null && state.status !== "idle";
  const flawed = invalid || error !== null;
  const shownActive = shownActiveOf(expanded, active, stations);

  const choose = (station: SearchStation) => {
    if (journeyStopIdOf(station) === null) return;
    onChange(plannerStationOf(station));
    setText(null);
    setOpen(false);
    setActive(-1);
  };

  const takeActive = (field: HTMLInputElement) => {
    const pick = pickOf(stations, active);
    if (!pick || journeyStopIdOf(pick) === null) return;
    choose(pick);
    onTaken?.(field);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === COMPOSING_KEY_CODE) return;
    const action = keyAction(event.key, expanded, stations.length);
    if (action === null) return;
    event.preventDefault();
    if (action === "take") takeActive(event.currentTarget);
    else if (action === "close") setOpen(false);
    else {
      setOpen(true);
      setActive((index) => nextActive(action, index, stations.length));
    }
  };

  return (
    <div className="relative flex flex-col">
      <div
        data-slot="station-field"
        className={cn(
          "relative flex min-h-12 items-center gap-2 rounded-xl px-3",
          ring
            ? "has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-focus has-[input:focus-visible]:-outline-offset-2"
            : "before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-pill before:bg-focus before:opacity-0 has-[input:focus-visible]:before:opacity-100",
          flawed && ring && "shadow-[inset_0_0_0_1.5px_var(--gl-error)]",
          mark !== "via" && "pr-14",
        )}
      >
        <Mark mark={mark} />
        <label htmlFor={inputId} className="type-caption w-12 shrink-0 text-ink-muted">
          {label}
        </label>
        <Input
          ref={input}
          id={inputId}
          role="combobox"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-invalid={flawed || undefined}
          aria-describedby={error !== null ? errorId : undefined}
          aria-activedescendant={shownActive >= 0 ? `${listId}-${shownActive}` : undefined}
          placeholder={placeholder}
          value={typed}
          autoComplete="off"
          spellCheck={false}
          maxLength={80}
          onChange={(event) => {
            setText(event.currentTarget.value);
            setActive(-1);
            setOpen(true);
            if (value !== null) onChange(null);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            setOpen(false);
            setText(null);
          }}
          onKeyDown={onKeyDown}
          className="flex-1 text-ellipsis rounded-none border-0 bg-transparent px-0 font-semibold hover:border-0 focus-visible:outline-none min-[641px]:text-[15px]"
        />
        {typed !== "" && mark !== "via" ? (
          <ClearButton
            label={label}
            onClear={() => {
              setText("");
              onChange(null);
              input.current?.focus();
            }}
          />
        ) : null}
      </div>
      {error !== null ? (
        <p id={errorId} className="type-caption m-0 wrap-break-word px-3 pb-2 text-ink">
          {error}
        </p>
      ) : null}
      <StationList
        id={listId}
        expanded={expanded}
        status={state.status}
        query={typed}
        stations={stations}
        active={shownActive}
        onChoose={choose}
        onPoint={setActive}
      />
    </div>
  );
}
