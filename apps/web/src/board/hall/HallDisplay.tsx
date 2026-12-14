import { LOCALE_TAGS } from "@gerlines/i18n";
import { type BoardCopy, useBoardCopy } from "@gerlines/i18n/board";
import { useFormatters, useLocale } from "@gerlines/i18n/react";
import type { StationWarnings } from "@gerlines/schema/signals";
import type { StationBoard, StationBoardRow } from "@gerlines/schema/station-board";
import { cn, Wordmark } from "@gerlines/ui";
import { AlertIcon } from "@gerlines/ui/icons";
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { slotButton } from "../../a11y/focus.ts";
import { warningLevel, warningTextOf } from "../../components/station/signals-model.ts";
import { useTimedAnswer } from "../../layers/use-timed-answer.ts";
import type { StationSelection } from "../../state/place-store.ts";
import { groupName } from "../BoardFilters.tsx";
import { HourRibbon } from "../HourRibbon.tsx";
import { filterRows, HOUR_MS, platformOf, timesOf } from "../model.ts";
import { useBoardStore } from "../store.ts";
import { useBoard } from "../use-board.ts";
import { useBoardClock } from "../use-board-clock.ts";
import { FlapText } from "./Flap.tsx";
import { HallControls } from "./HallControls.tsx";
import { HALL_COLUMNS, HallRow } from "./HallRow.tsx";

const STEP_MS = 30_000;
const WARNING_STEP_MS = 5 * 60_000;
const PLATFORM_MAX = 6;
/** A small station fills the display from further ahead. */
const AHEAD_HOURS = [2, 6, 12] as const;

function HallClock() {
  const { clock } = useFormatters();
  const now = useBoardClock(1_000);
  return (
    <FlapText
      text={now === null ? "  :  " : clock(now)}
      length={5}
      className="shrink-0 font-semibold text-[5.2em]"
    />
  );
}

/** A name of this many letters or more takes a smaller size, so it stays on one line beside the clock. */
const LONG_NAME = 20;

function HallHead({
  station,
  now,
  words,
}: {
  station: StationSelection;
  now: number;
  words: readonly string[];
}) {
  const locale = useLocale();
  const date = new Intl.DateTimeFormat(LOCALE_TAGS[locale], {
    timeZone: "Europe/Berlin",
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  return (
    <header className="flex items-center justify-between gap-[3em]">
      <div className="flex min-w-0 flex-col gap-[0.5em]">
        <h2
          className={cn(
            "m-0 truncate font-extrabold leading-[1.1] tracking-[-0.03em]",
            station.name.length < LONG_NAME ? "text-[4.8em]" : "text-[3.4em]",
          )}
        >
          {station.name}
        </h2>
        <p className="m-0 flex gap-[1.4em] text-[1.7em] leading-none">
          <span className="font-semibold">{words.join(", ")}</span>
          <span className="text-ink-muted">{now === 0 ? "" : date.format(now)}</span>
        </p>
      </div>
      <HallClock />
    </header>
  );
}

function HallWarning({ station }: { station: StationSelection }) {
  const locale = useLocale();
  const at = useBoardClock(WARNING_STEP_MS);
  const held = useTimedAnswer<StationWarnings>(
    at === null
      ? null
      : `/api/v1/stations/${encodeURIComponent(station.id)}/warnings?at=${new Date(at).toISOString()}`,
    ["warnings"],
  );
  const [worst] = [...(held.answer?.warnings ?? [])].sort(
    (a, b) => (warningLevel(b) ?? 0) - (warningLevel(a) ?? 0),
  );
  const text = worst ? warningTextOf(worst, locale) : undefined;
  if (!text) return null;
  return (
    <p
      className="m-0 flex min-w-0 items-center gap-[0.6em] text-[1.25em] leading-none"
      lang={text.language}
    >
      <AlertIcon aria-hidden="true" className="size-[1.2em] shrink-0 text-delay-minor-text" />
      <span className="truncate">
        {text.headline ?? text.event}
        <span className="text-ink-muted"> {text.sourceLine}</span>
      </span>
    </p>
  );
}

function HallFoot({ board, copy }: { board: StationBoard | null; copy: BoardCopy }) {
  const sources = [...new Set((board?.sources ?? []).map(({ attribution }) => attribution))];
  return (
    <footer className="flex items-center justify-between gap-[3em] text-[0.95em] text-ink-muted leading-none">
      <span className="flex min-w-0 gap-[1.8em] overflow-hidden whitespace-nowrap">
        <span className="text-ink">{copy.hallNotDb}</span>
        {sources.length === 0 ? null : <span>{`${copy.sources}:`}</span>}
        {sources.map((source) => (
          <span key={source}>{source}</span>
        ))}
      </span>
      <Wordmark label="GerLines" className="h-[1.9em] w-auto shrink-0 text-ink" />
    </footer>
  );
}

/** Rows to show: the filtered board, read further ahead while the display has empty lines. */
function useHallRows(
  station: StationSelection,
  direction: "departures" | "arrivals",
  slots: number,
) {
  const filter = useBoardStore((state) => state.filter);
  const [reach, setReach] = useState(0);
  const at = useBoardClock(STEP_MS);
  const data = useBoard({
    stationId: station.id,
    direction,
    at,
    span: { back: 0, ahead: AHEAD_HOURS[reach] ?? 12 },
  });
  const rows = filterRows(data.board?.rows ?? [], filter);
  const short =
    data.board !== null &&
    !data.loading &&
    data.span?.ahead === AHEAD_HOURS[reach] &&
    rows.length < slots;
  useEffect(() => {
    if (short) setReach((held) => Math.min(AHEAD_HOURS.length - 1, held + 1));
  }, [short]);
  return { board: data.board, rows, at };
}

/** Height of one line in the display's own unit. */
const LINE_EM = 3.7;
const LINES_FIRST = 8;

/** As many lines as fit the screen: eight on a wide one, more on a portrait one. */
function useLines(list: RefObject<HTMLElement | null>): number {
  const [lines, setLines] = useState(LINES_FIRST);
  useLayoutEffect(() => {
    const element = list.current;
    if (element === null || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const unit = Number.parseFloat(getComputedStyle(element).fontSize);
      const fit = Math.floor(element.clientHeight / (LINE_EM * unit));
      if (fit > 0) setLines(fit);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [list]);
  return lines;
}

function platformPositions(rows: readonly StationBoardRow[]): number {
  return Math.min(
    PLATFORM_MAX,
    Math.max(0, ...rows.map((row) => platformOf(row)?.shown.length ?? 0)),
  );
}

/** Keeps the screen on while the display is open, where the browser allows it. */
function useWakeLock(): void {
  useEffect(() => {
    let lock: WakeLockSentinel | undefined;
    let closed = false;
    const ask = async () => {
      if (document.visibilityState !== "visible" || !("wakeLock" in navigator)) return;
      const held = await navigator.wakeLock.request("screen").catch(() => undefined);
      if (closed) void held?.release();
      else lock = held;
    };
    void ask();
    document.addEventListener("visibilitychange", ask);
    return () => {
      closed = true;
      document.removeEventListener("visibilitychange", ask);
      void lock?.release();
    };
  }, []);
}

/** The page behind is out of sight and out of reach while the display covers it. */
function useCoverPage(close: () => void): void {
  useEffect(() => {
    const page = document.getElementById("root");
    if (page) {
      page.inert = true;
      page.style.visibility = "hidden";
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (page) {
        page.inert = false;
        page.style.visibility = "";
      }
    };
  }, [close]);
}

/**
 * The board as a hall display: the whole screen, sized to it, so it reads from across a room. Split flaps show what
 * changed, the dots of the hour drift to the left as trains leave, and the controls fade while nobody moves. It shows
 * the map's clock, the chosen direction and the filters of the panel (a display of one platform).
 */
export function HallDisplay({ station }: { station: StationSelection }) {
  const copy = useBoardCopy();
  const display = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const lines = useLines(list);
  const direction = useBoardStore((state) =>
    state.view === "arrivals" ? "arrivals" : "departures",
  );
  const filter = useBoardStore((state) => state.filter);
  const { board, rows, at } = useHallRows(station, direction, lines);
  const close = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    useBoardStore.getState().setHall(false);
    requestAnimationFrame(() => slotButton("hall-button")()?.focus());
  }, []);
  useCoverPage(close);
  useWakeLock();
  useEffect(() => display.current?.focus({ preventScroll: true }), []);
  const now = board === null ? (at ?? 0) : Date.parse(board.at);
  const shown = rows.slice(0, lines);
  const platforms = platformPositions(rows);
  const title = direction === "departures" ? copy.departures : copy.arrivals;
  return createPortal(
    <div
      ref={display}
      role="dialog"
      tabIndex={-1}
      aria-modal="true"
      aria-label={`${station.name}, ${title}`}
      data-slot="hall-display"
      className="fixed inset-0 z-50 bg-surface outline-none text-ink [--flap-gap:color-mix(in_srgb,var(--gl-surface)_70%,transparent)] [--flap:var(--gl-neutral)]"
    >
      <div className="flex h-full flex-col gap-[1.05em] overflow-hidden px-[3.4em] pt-[2.2em] pb-[1.5em] text-[min(1vw,1.78vh)]">
        <HallHead
          station={station}
          now={now}
          words={[
            title,
            ...filter.groups.map((group) => groupName(group, copy)),
            ...(filter.track === null ? [] : [copy.track(filter.track)]),
          ]}
        />
        <HourRibbon
          rows={rows.filter((row) => timesOf(row).shown < now + HOUR_MS)}
          fromMs={now}
          levels={5}
          pitch={13}
        />
        <div className="flex min-h-0 flex-1 flex-col">
          <div
            aria-hidden="true"
            className={`${HALL_COLUMNS} pb-[0.5em] text-[1em] text-ink-muted`}
          >
            <span>{copy.colTime}</span>
            <span />
            <span>{direction === "departures" ? copy.colTo : copy.colFrom}</span>
            <span className="text-right">{platforms === 0 ? "" : copy.colPlatform}</span>
            <span className="text-right">{copy.colStatus}</span>
          </div>
          <ol ref={list} className="m-0 flex min-h-0 flex-1 list-none flex-col p-0">
            {Array.from({ length: lines }, (_, slot) => (
              <HallRow
                key={slot}
                slot={slot}
                row={shown[slot] ?? null}
                now={now}
                direction={direction}
                platformLength={platforms}
              />
            ))}
          </ol>
        </div>
        <HallWarning station={station} />
        <HallFoot board={board} copy={copy} />
      </div>
      <HallControls direction={direction} onClose={close} />
    </div>,
    document.body,
  );
}
