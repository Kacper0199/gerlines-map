import { useLinesCopy } from "@gerlines/i18n/lines";
import { useCopy, useFormatters } from "@gerlines/i18n/react";
import {
  RUNNING_SORTS,
  type RunningSort,
  type RunningTrain,
  type RunningTrains,
  type StationListItem,
  type StationsAnswer,
} from "@gerlines/schema/pickers";
import { Button, cn, InfoTip, SearchField, StateMessage } from "@gerlines/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { PillSelect } from "../components/shell/PillSelect.tsx";
import { apiTrainTitle } from "../components/train/bare-name.ts";
import { DelayPill } from "../components/train/card/DelayPill.tsx";
import { notePickedTrain } from "../components/train/picked-trains.ts";
import { wholeDelayMinutes } from "../modes/delay.ts";
import { useAppStore } from "../state/store.ts";
import { loadStation } from "../url/apply-view.ts";
import { browserApplyStores } from "../url/store-target.ts";
import { fetchRunningTrains, fetchStations } from "./lines-client.ts";
import { FIRST_ROWS, PickerRows } from "./picker-shape.tsx";
import { useLinesStore } from "./store.ts";
import { type Pages, usePages } from "./use-pages.ts";
import { berlinDayOf, useHeldAt, useWorldMinute } from "./use-world.ts";

export { FIRST_ROWS };

const PAGE = 30;
const TYPING_PAUSE_MS = 250;
/** The orders of the train picker; the API knows more, these three answer what people look for. */
const TRAIN_SORTS = ["category", "delay", "departure"] as const satisfies readonly RunningSort[];
const STATION_SORTS = ["size", "name"] as const;

function useTyped(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

function PickerList<T, Item>({
  pages,
  loading,
  failed,
  none,
  children,
}: {
  pages: Pages<T, Item>;
  loading: string;
  failed: string;
  none: string;
  children: (item: Item) => ReactNode;
}) {
  const copy = useLinesCopy();
  const { count } = useFormatters();
  const [shown, setShown] = useState(FIRST_ROWS);
  const list = useRef<HTMLUListElement>(null);
  const focusAt = useRef<number | null>(null);
  const rendered = Math.min(shown, pages.items.length);
  useEffect(() => {
    const index = focusAt.current;
    if (index === null || rendered <= index) return;
    focusAt.current = null;
    list.current?.querySelectorAll<HTMLElement>("li > button")[index]?.focus();
  }, [rendered]);
  if (pages.status === "failed") {
    return (
      <StateMessage
        kind="error"
        className="py-6"
        title={pages.failure === "not-configured" ? copy.notConfigured : failed}
        action={
          <Button variant="secondary" onClick={pages.retry}>
            {copy.retry}
          </Button>
        }
      />
    );
  }
  if (!pages.first) {
    return <PickerRows label={loading} />;
  }
  if (pages.items.length === 0) {
    return <StateMessage kind="empty" className="py-6" title={none} />;
  }
  const visible = pages.items.slice(0, shown);
  const held = pages.items.length > shown;
  return (
    <div className="flex flex-col">
      <ul
        ref={list}
        className={cn(
          "content-enter m-0 list-none p-0",
          pages.status === "loading" && "opacity-60",
        )}
      >
        {visible.map(children)}
      </ul>
      <p role="status" className="sr-only">
        {shown > FIRST_ROWS ? copy.explorer.shown(count(visible.length)) : ""}
      </p>
      {held || pages.hasMore ? (
        <Button
          variant="secondary"
          className="mt-2 self-center"
          loading={!held && pages.loadingMore}
          onClick={() => {
            focusAt.current = visible.length;
            setShown(shown + PAGE);
            if (!held) pages.more();
          }}
        >
          {copy.explorer.more}
        </Button>
      ) : null}
    </div>
  );
}

const ROW =
  "focus-ring press-row -mx-2 flex min-h-13 w-[calc(100%+16px)] items-center gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-raised-hover";
function TrainRow({ entry, listedAtMs }: { entry: RunningTrain; listedAtMs: number | null }) {
  const copy = useLinesCopy();
  const { clock } = useFormatters();
  const words = useCopy();
  const naming = words.train;
  const { train } = entry;
  const title = apiTrainTitle(train, naming);
  const name = train.trainNumber && !title.includes(train.trainNumber) ? train.trainNumber : null;
  return (
    <li className="relative border-hairline border-b last:border-b-0">
      <button
        type="button"
        data-slot="pick-train-row"
        className={cn(ROW, !entry.onMap && "pb-7")}
        onClick={() => {
          if (listedAtMs !== null) notePickedTrain(entry, listedAtMs);
          useAppStore.getState().select(train.tripInstanceId);
        }}
      >
        <span className="sr-only">
          {copy.pickTrain.open(name ? `${title} ${name}` : title, entry.destination.name)}
        </span>
        <span className="flex min-w-0 flex-1 flex-col leading-snug">
          <span aria-hidden="true" className="min-w-0 text-[14px] text-ink">
            <span className="me-1.5 whitespace-nowrap font-semibold">{title}</span>
            {name ? (
              <span className="num me-1.5 whitespace-nowrap text-[12px] text-ink-muted">
                {name}
              </span>
            ) : null}
            <span data-slot="pick-train-destination" className="wrap-break-word">
              {copy.towards(entry.destination.name)}
            </span>
          </span>
          {entry.next ? (
            <span className="wrap-break-word text-[12px] text-ink-muted">
              {copy.pickTrain.next(entry.next.name, clock(Date.parse(entry.next.arrival)))}
            </span>
          ) : null}
          {entry.onMap ? null : <span className="sr-only">{copy.pickTrain.offMap}</span>}
        </span>
        <DelayPill
          minutes={entry.delaySeconds === null ? null : wholeDelayMinutes(entry.delaySeconds)}
          labels={words.delay}
          size="row"
        />
      </button>
      {entry.onMap ? null : (
        <span
          data-slot="pick-train-off-map"
          className="pointer-events-none absolute bottom-1 left-0 flex h-6 items-center gap-0.5 whitespace-nowrap text-[12px] text-ink-muted"
        >
          <span aria-hidden="true">{copy.pickTrain.offMap}</span>
          <InfoTip
            label={copy.pickTrain.offMapAbout(name ? `${title} ${name}` : title)}
            align="start"
            className="pointer-events-auto"
          >
            {copy.pickTrain.offMapWhy}
          </InfoTip>
        </span>
      )}
    </li>
  );
}

/** The list of running trains is read again once the map's clock is this far from the instant it was read at. */
const RUNNING_STALE_MS = 10 * 60_000;

/**
 * The trains running at the instant the map shows, to pick one: by number, line or destination, in three orders. While
 * the live data is out the search is not called running, as the drawer's count says the time it is from.
 */
export function TrainPicker() {
  const copy = useLinesCopy();
  const { search } = useCopy();
  const [typed, setTyped] = useState("");
  const [sort, setSort] = useState<RunningSort>("category");
  const q = useTyped(typed.trim());
  const liveOut = useAppStore(
    (state) => state.status.state === "error" || state.status.state === "stale",
  );
  const world = useWorldMinute();
  const at = useHeldAt(world, JSON.stringify({ q, sort }), RUNNING_STALE_MS);
  const query = { at, q, sort, limit: PAGE };
  const pages = usePages(
    world.ready ? JSON.stringify(query) : null,
    (cursor, signal) => fetchRunningTrains({ ...query, cursor }, { signal }),
    (answer: RunningTrains) => ({ items: answer.trains, nextCursor: answer.nextCursor }),
  );
  return (
    <div data-slot="pick-train" className="flex flex-col gap-2">
      <SearchField
        label={liveOut ? copy.pickTrain.labelLiveOut : copy.pickTrain.label}
        placeholder={copy.pickTrain.search}
        clearLabel={search.clear}
        value={typed}
        onValueChange={setTyped}
      />
      <PillSelect
        aria-label={copy.explorer.sortLabel}
        className="self-start"
        value={sort}
        onChange={(event) => {
          const next = RUNNING_SORTS.find((entry) => entry === event.target.value);
          if (next) setSort(next);
        }}
      >
        {TRAIN_SORTS.map((value) => (
          <option key={value} value={value}>
            {copy.pickTrain.sorts[value]}
          </option>
        ))}
      </PillSelect>
      <PickerList
        key={JSON.stringify({ q, sort })}
        pages={pages}
        loading={copy.pickTrain.loading}
        failed={copy.pickTrain.failed}
        none={copy.pickTrain.none}
      >
        {(entry: RunningTrain) => (
          <TrainRow
            key={entry.train.tripInstanceId}
            entry={entry}
            listedAtMs={at === undefined ? null : Date.parse(at)}
          />
        )}
      </PickerList>
    </div>
  );
}

function StationRow({ station }: { station: StationListItem }) {
  const copy = useLinesCopy();
  const { count } = useFormatters();
  return (
    <li className="border-hairline border-b last:border-b-0">
      <button
        type="button"
        data-slot="pick-station-row"
        className={ROW}
        onClick={() => {
          useAppStore.getState().select(null);
          loadStation(station.id, { fly: true }, browserApplyStores());
        }}
      >
        <span className="sr-only">{copy.pickStation.open(station.name)}</span>
        <span
          aria-hidden="true"
          className="min-w-0 flex-1 truncate font-semibold text-[14px] text-ink"
        >
          {station.name}
        </span>
        <span
          className="num shrink-0 text-[13px] text-ink-muted"
          title={copy.pickStation.trains(count(station.trains))}
        >
          <span aria-hidden="true">{count(station.trains)}</span>
          <span className="sr-only">{copy.pickStation.trains(count(station.trains))}</span>
        </span>
      </button>
    </li>
  );
}

/** Every station of the timetable, the biggest first or from A to Z, to pick one by its name. */
export function StationPicker() {
  const copy = useLinesCopy();
  const { search } = useCopy();
  const [typed, setTyped] = useState("");
  const sort = useLinesStore((state) => state.stationSort);
  const setSort = useLinesStore((state) => state.setStationSort);
  const q = useTyped(typed.trim());
  const world = useWorldMinute();
  const at = useHeldAt(world, JSON.stringify({ q, sort, day: berlinDayOf(world.at) }));
  const query = { at, q, sort, limit: PAGE };
  const pages = usePages(
    world.ready ? JSON.stringify(query) : null,
    (cursor, signal) => fetchStations({ ...query, cursor }, { signal }),
    (answer: StationsAnswer) => ({ items: answer.stations, nextCursor: answer.nextCursor }),
  );
  return (
    <div data-slot="pick-station" className="flex flex-col gap-2">
      <SearchField
        label={copy.pickStation.label}
        placeholder={copy.pickStation.search}
        clearLabel={search.clear}
        value={typed}
        onValueChange={setTyped}
      />
      <div className="flex items-end justify-between gap-3">
        <PillSelect
          aria-label={copy.explorer.sortLabel}
          className="shrink-0"
          value={sort}
          onChange={(event) => {
            const next = STATION_SORTS.find((entry) => entry === event.target.value);
            if (next) setSort(next);
          }}
        >
          {STATION_SORTS.map((value) => (
            <option key={value} value={value}>
              {copy.pickStation.sorts[value]}
            </option>
          ))}
        </PillSelect>
        <p className="type-caption m-0 text-right text-[11px] text-ink-muted">
          {copy.pickStation.column}
        </p>
      </div>
      <PickerList
        key={JSON.stringify({ q, sort })}
        pages={pages}
        loading={copy.pickStation.loading}
        failed={copy.pickStation.failed}
        none={copy.pickStation.none}
      >
        {(station: StationListItem) => <StationRow key={station.id} station={station} />}
      </PickerList>
    </div>
  );
}
