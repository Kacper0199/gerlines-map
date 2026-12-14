import { LOCALE_TAGS } from "@gerlines/i18n";
import { useJourneysCopy } from "@gerlines/i18n/journeys";
import { useLocale } from "@gerlines/i18n/react";
import { cn, Popover, PopoverContent, PopoverTrigger } from "@gerlines/ui";
import {
  CalendarIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from "@gerlines/ui/icons";
import { type KeyboardEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { berlinInstantOf } from "./berlin-time.ts";
import { formatWeekday } from "./format.ts";
import { calendarKey, clampDay, monthGrid, monthOf, shiftDay, shiftMonth } from "./planner-time.ts";

/** The days a journey may be asked for around the map's day (assumed: the router's own range is not exposed). */
export const DAYS_BEFORE = 1;
export const DAYS_AFTER = 60;

const noonOf = (day: string) => berlinInstantOf(`${day}T12:00`) ?? Date.parse(`${day}T12:00:00Z`);

function useCalendarWords(locale: ReturnType<typeof useLocale>) {
  return useMemo(() => {
    const tag = LOCALE_TAGS[locale];
    const month = new Intl.DateTimeFormat(tag, {
      month: "long",
      year: "numeric",
      timeZone: "Europe/Berlin",
    });
    const weekday = new Intl.DateTimeFormat(tag, { weekday: "narrow", timeZone: "UTC" });
    const weekdayLong = new Intl.DateTimeFormat(tag, { weekday: "long", timeZone: "UTC" });
    const monday = Date.UTC(2026, 10, 2, 12);
    const weekdays = Array.from({ length: 7 }, (_, index) => ({
      short: weekday.format(monday + index * 86_400_000),
      long: weekdayLong.format(monday + index * 86_400_000),
    }));
    return {
      month: (value: string) => month.format(noonOf(`${value}-15`)),
      day: (value: string) => `${formatWeekday(locale, noonOf(value))} ${value.slice(0, 4)}`,
      weekdays,
    };
  }, [locale]);
}

const DAY_BUTTON = cn(
  "focus-ring num mx-auto grid size-10 place-items-center rounded-pill text-[13px] text-ink transition-colors max-sm:size-11",
  "enabled:hover:bg-raised-hover enabled:active:bg-raised-active disabled:cursor-default disabled:text-ink-muted/50",
);

const MONTH_BUTTON =
  "focus-ring press-feedback grid size-10 place-items-center rounded-pill text-ink-muted transition-colors enabled:hover:bg-raised-hover enabled:hover:text-ink disabled:opacity-40 max-sm:size-11";

/**
 * The day of the journey as a pill that names it and opens a month calendar: Monday first, the chosen day filled, the
 * map's own day ringed, days outside the range the planner asks for disabled. The arrow keys walk days and weeks,
 * Home and End the week, Page Up and Page Down the months; one day holds the tab stop.
 */
export function DayPicker({
  day,
  today,
  onChoose,
  className,
}: {
  /** The chosen day, `YYYY-MM-DD`. */
  day: string;
  /** The day the map shows, `YYYY-MM-DD`. */
  today: string;
  onChoose: (day: string) => void;
  className?: string;
}) {
  const { journeys } = useJourneysCopy();
  const locale = useLocale();
  const words = useCalendarWords(locale);
  const first = shiftDay(today, -DAYS_BEFORE);
  const last = shiftDay(today, DAYS_AFTER);
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(clampDay(day, first, last));
  const [month, setMonth] = useState(monthOf(day));
  const moved = useRef(false);
  const grid = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!(open && moved.current)) return;
    moved.current = false;
    grid.current?.querySelector<HTMLButtonElement>(`[data-day="${focused}"]`)?.focus();
  }, [open, focused]);

  const moveTo = (target: string) => {
    const next = clampDay(target, first, last);
    moved.current = true;
    setFocused(next);
    setMonth(monthOf(next));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = calendarKey(event.key, focused);
    if (target === null) return;
    event.preventDefault();
    moveTo(target);
  };

  const showMonth = (next: string) => {
    setMonth(next);
    setFocused(clampDay(next === monthOf(day) ? day : `${next}-01`, first, last));
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setMonth(monthOf(day));
          setFocused(clampDay(day, first, last));
        }
        setOpen(next);
      }}
    >
      <PopoverTrigger
        data-slot="planner-day"
        aria-label={`${journeys.day}, ${words.day(day)}`}
        className={cn(
          "focus-ring control-ring group/day inline-flex h-target min-w-0 items-center justify-between gap-1.5 rounded-pill bg-raised pr-2.5 pl-3.5 font-semibold text-[13px] text-ink transition-colors hover:bg-raised-hover data-popup-open:bg-raised-active",
          className,
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <CalendarIcon aria-hidden="true" className="size-4 shrink-0 text-ink-muted" />
          <span className="truncate">{formatWeekday(locale, noonOf(day))}</span>
        </span>
        <ChevronDownIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-ink-muted transition-transform group-data-popup-open/day:rotate-180 motion-reduce:transition-none"
        />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={journeys.day}
        className="w-auto gap-2 p-3"
        initialFocus={() =>
          grid.current?.querySelector<HTMLButtonElement>('[tabindex="0"]') ?? null
        }
      >
        <div className="flex items-center justify-between">
          <button
            type="button"
            aria-label={journeys.monthPrevious}
            disabled={month <= monthOf(first)}
            onClick={() => showMonth(shiftMonth(month, -1))}
            className={MONTH_BUTTON}
          >
            <ChevronLeftIcon aria-hidden="true" className="size-4" />
          </button>
          <p aria-live="polite" className="m-0 font-semibold text-[14px] text-ink">
            {words.month(month)}
          </p>
          <button
            type="button"
            aria-label={journeys.monthNext}
            disabled={month >= monthOf(last)}
            onClick={() => showMonth(shiftMonth(month, 1))}
            className={MONTH_BUTTON}
          >
            <ChevronRightIcon aria-hidden="true" className="size-4" />
          </button>
        </div>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys move the focus between the day buttons */}
        <div ref={grid} data-slot="planner-calendar" onKeyDown={onKeyDown}>
          <div aria-hidden="true" className="grid grid-cols-7 pb-1">
            {words.weekdays.map(({ short, long }) => (
              <span
                key={long}
                className="grid h-6 place-items-center font-semibold text-[11px] text-ink-muted"
              >
                {short}
              </span>
            ))}
          </div>
          {monthGrid(month).map((week) => (
            <div key={week.find(Boolean)} className="grid grid-cols-7">
              {week.map((cell, index) =>
                cell === null ? (
                  <span key={words.weekdays[index]?.long} />
                ) : (
                  <button
                    key={cell}
                    type="button"
                    data-day={cell}
                    aria-label={words.day(cell)}
                    aria-pressed={cell === day}
                    aria-current={cell === today ? "date" : undefined}
                    disabled={cell < first || cell > last}
                    tabIndex={cell === focused ? 0 : -1}
                    onFocus={() => setFocused(cell)}
                    onClick={() => {
                      onChoose(cell);
                      setOpen(false);
                    }}
                    className={cn(
                      DAY_BUTTON,
                      cell === today && "shadow-[inset_0_0_0_1px_var(--gl-control-ring-hover)]",
                      cell === day && "bg-ink font-semibold text-on-ink enabled:hover:bg-ink",
                    )}
                  >
                    {Number(cell.slice(8))}
                  </button>
                ),
              )}
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
