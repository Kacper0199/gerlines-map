import { LOCALE_TAGS } from "@gerlines/i18n";
import { usePlaybackCopy } from "@gerlines/i18n/playback";
import { useLocale } from "@gerlines/i18n/react";
import {
  cn,
  IconButton,
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@gerlines/ui";
import { CalendarIcon, ChevronLeftIcon, ChevronRightIcon } from "@gerlines/ui/icons";
import { useMemo, useState } from "react";
import { NARROW_PANEL_QUERY, useMediaQuery } from "../../hooks/use-media-query.ts";
import type { RenderedDay } from "../days.ts";
import { type CalendarCell, calendarMonths, completeness } from "./model.ts";

const NOON_MS = 12 * 3_600_000;
/** A Monday, to name the weekdays of the head row. */
const MONDAY_MS = Date.UTC(2026, 10, 9, 12);

function useDateNames() {
  const locale = useLocale();
  return useMemo(() => {
    const format = (options: Intl.DateTimeFormatOptions) => {
      const formatter = new Intl.DateTimeFormat(LOCALE_TAGS[locale], {
        timeZone: "Europe/Berlin",
        ...options,
      });
      return (ms: number) => formatter.format(ms);
    };
    return {
      day: format({ weekday: "short", day: "numeric", month: "long" }),
      dayShort: format({ weekday: "short", day: "numeric", month: "short" }),
      dayBare: format({ day: "numeric", month: "short" }),
      month: format({ month: "long", year: "numeric" }),
      weekday: format({ weekday: "short" }),
    };
  }, [locale]);
}

function DayCell({
  cell,
  chosen,
  name,
  onDay,
}: {
  cell: CalendarCell;
  chosen: boolean;
  name: string;
  onDay: (day: RenderedDay) => void;
}) {
  const { ribbon: copy } = usePlaybackCopy();
  const { day } = cell;
  if (day === null) {
    return (
      <span className="num flex h-10 items-start justify-center pt-2 text-[13px] text-ink-muted/60">
        {cell.dayOfMonth}
      </span>
    );
  }
  const { ready, of } = completeness(day);
  return (
    <button
      type="button"
      aria-pressed={chosen}
      aria-label={copy.calendarDay({ day: name, ready: String(ready), hours: String(of) })}
      title={copy.calendarDay({ day: name, ready: String(ready), hours: String(of) })}
      onClick={() => onDay(day)}
      className={cn(
        "focus-ring num flex h-10 w-full cursor-pointer flex-col items-center justify-center gap-1 rounded-[10px] font-semibold text-[13px] text-ink",
        chosen ? "bg-ink/15" : "hover:bg-ink/8",
      )}
    >
      {cell.dayOfMonth}
      <span aria-hidden="true" className="h-1 w-6 overflow-hidden rounded-pill bg-ink/20">
        <span
          className="block h-full bg-ink forced-colors:bg-[CanvasText]"
          style={{ width: `${(ready / of) * 100}%` }}
        />
      </span>
    </button>
  );
}

/** The day of the playback, chosen from a month that marks the recorded days and how many of their hours are ready. */
export function DayCalendar({
  days,
  day,
  onDay,
}: {
  days: readonly RenderedDay[];
  day: RenderedDay;
  onDay: (day: RenderedDay) => void;
}) {
  const copy = usePlaybackCopy();
  const names = useDateNames();
  const narrow = useMediaQuery(NARROW_PANEL_QUERY);
  const months = useMemo(() => calendarMonths(days), [days]);
  const [open, setOpen] = useState(false);
  const [shownKey, setShownKey] = useState<string | null>(null);
  const index = Math.max(
    0,
    months.findIndex((month) => month.key === (shownKey ?? day.key.slice(0, 7))),
  );
  const month = months[index];
  const noon = day.start * 1000 + NOON_MS;
  const dayName = narrow ? names.dayShort(noon) : names.day(noon);
  const turn = (by: number) => setShownKey(months[index + by]?.key ?? null);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setShownKey(null);
      }}
    >
      <PopoverTrigger
        data-slot="playback-day"
        aria-label={`${copy.dayChoice}, ${dayName}`}
        className="focus-ring press-feedback flex h-target min-w-0 cursor-pointer items-center gap-2 rounded-pill bg-ink/8 pr-4 pl-3 @max-[560px]:px-3 font-semibold text-[13px] text-ink shadow-[inset_0_0_0_1px_var(--gl-control-ring)] hover:bg-ink/16 hover:shadow-[inset_0_0_0_1px_var(--gl-control-ring-hover)] aria-expanded:bg-ink/16"
      >
        <CalendarIcon size={18} className="shrink-0 @max-[560px]:hidden" />
        <span className="truncate @max-[560px]:hidden">{dayName}</span>
        <span aria-hidden="true" className="truncate @min-[560px]:hidden">
          {names.dayBare(noon)}
        </span>
      </PopoverTrigger>
      {month === undefined ? null : (
        <PopoverContent side="top" align="end" className="w-[300px] gap-2 p-3">
          <PopoverTitle className="sr-only">{copy.ribbon.calendar}</PopoverTitle>
          <div className="flex items-center justify-between">
            <IconButton
              label={copy.ribbon.calendarPrevious}
              disabled={index === 0}
              onClick={() => turn(-1)}
            >
              <ChevronLeftIcon size={16} />
            </IconButton>
            <span className="type-body-strong text-ink" aria-live="polite">
              {names.month(Date.parse(`${month.key}-15T12:00:00Z`))}
            </span>
            <IconButton
              label={copy.ribbon.calendarNext}
              disabled={index === months.length - 1}
              onClick={() => turn(1)}
            >
              <ChevronRightIcon size={16} />
            </IconButton>
          </div>
          <table className="w-full table-fixed border-collapse">
            <thead>
              <tr>
                {Array.from({ length: 7 }, (_, weekday) => MONDAY_MS + weekday * 86_400_000).map(
                  (ms) => (
                    <th key={ms} scope="col" className="type-caption font-normal text-ink-muted">
                      {names.weekday(ms)}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {month.weeks.map((week) => (
                <tr key={week.find((cell) => cell !== null)?.key}>
                  {week.map((cell, weekday) => (
                    <td key={weekday} className="p-0.5">
                      {cell === null ? null : (
                        <DayCell
                          cell={cell}
                          chosen={cell.key === day.key}
                          name={names.day(Date.parse(`${cell.key}T12:00:00Z`))}
                          onDay={(next) => {
                            setOpen(false);
                            onDay(next);
                          }}
                        />
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="type-caption m-0 text-ink-muted">{copy.ribbon.calendarHint}</p>
        </PopoverContent>
      )}
    </Popover>
  );
}
