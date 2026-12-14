import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { useLocale } from "@gerlines/i18n/react";
import { formatDay, monthName, numberFormat, weekdayName } from "../format.ts";
import { heatBounds, heatColour, heatLevel } from "../heat.ts";
import { percentOf } from "../model.ts";
import { YEAR_WEEKS, type YearDay } from "../rhythm-model.ts";
import { HeatLegend } from "./HeatLegend.tsx";
import { type MarkBox, MarkFrame } from "./mark-frame.tsx";

const LEFT = 26;
const MONTHS = 16;
const BAND_GAP = 10;
const GAP = 2;
const PER_BAND = Math.ceil(YEAR_WEEKS / 2);
const MAX_CELL = 18;

const cellOf = (width: number) => Math.min(MAX_CELL, (width - LEFT) / PER_BAND);
const bandHeight = (cell: number) => MONTHS + cell * 7 + BAND_GAP;

function boxOf(width: number, index: number): MarkBox {
  const cell = cellOf(width);
  const week = Math.floor(index / 7);
  return {
    x: LEFT + (week % PER_BAND) * cell,
    y: Math.floor(week / PER_BAND) * bandHeight(cell) + MONTHS + (index % 7) * cell,
    width: cell,
    height: cell,
  };
}

function indexAt(width: number, x: number, y: number): number | null {
  const cell = cellOf(width);
  const band = Math.floor(y / bandHeight(cell));
  const row = Math.floor((y - band * bandHeight(cell) - MONTHS) / cell);
  const column = Math.floor((x - LEFT) / cell);
  if (band < 0 || band > 1 || row < 0 || row > 6 || column < 0 || column >= PER_BAND) return null;
  const index = (band * PER_BAND + column) * 7 + row;
  return index < YEAR_WEEKS * 7 ? index : null;
}

const MOVES: Readonly<Record<string, number>> = {
  ArrowUp: -1,
  ArrowDown: 1,
  ArrowLeft: -7,
  ArrowRight: 7,
};

function DaySquare({
  day,
  box,
  value,
  bounds,
  active,
}: {
  day: string;
  box: MarkBox;
  value: YearDay | undefined;
  bounds: readonly number[];
  active: boolean;
}) {
  const missing = value === undefined;
  const idleStroke = missing ? "var(--gl-hairline)" : "none";
  return (
    <rect
      data-day={day}
      data-source={value?.source}
      x={box.x + GAP / 2}
      y={box.y + GAP / 2}
      width={box.width - GAP}
      height={box.height - GAP}
      rx={3}
      fill={missing ? "none" : heatColour(heatLevel(value.share, bounds), bounds.length + 1)}
      stroke={active ? "var(--gl-ink)" : idleStroke}
      strokeWidth={active ? 1.5 : 1}
    />
  );
}

/** A year of days in two bands of weeks, Monday on top; a day without data is an outline. */
export function YearCalendar({
  days,
  values,
  last,
  onPick,
}: {
  days: readonly string[];
  values: ReadonlyMap<string, YearDay>;
  last: string;
  onPick: (day: string) => void;
}) {
  const { outlook, stats } = useOutlookCopy();
  const locale = useLocale();
  const shares = days.flatMap((day) => {
    const value = day > last ? undefined : values.get(day);
    return value === undefined ? [] : [value.share];
  });
  const bounds = heatBounds(shares);
  const within = (index: number | null) =>
    index !== null && index >= 0 && (days[index] ?? "9999") <= last ? index : null;
  const monthStarts = days.flatMap((day, index) =>
    day.endsWith("-01") && day <= last ? [{ day, week: Math.floor(index / 7) }] : [],
  );
  return (
    <div className="flex flex-col gap-2">
      <MarkFrame
        label={outlook.year.title}
        hint={outlook.year.hint}
        first={days.indexOf(last)}
        boxOf={boxOf}
        indexAt={(width, x, y) => within(indexAt(width, x, y))}
        step={(index, key) => within(index + (MOVES[key] ?? 0))}
        tipAt={(index) => {
          const day = days[index];
          if (day === undefined) return null;
          const value = values.get(day);
          const arrivals = numberFormat(locale, 0);
          return {
            title: formatDay(day, locale),
            rows: [
              {
                label: stats.punctual.title,
                value: percentOf(value?.share ?? null, locale) ?? outlook.scale.missing,
              },
              ...(value === undefined
                ? []
                : [
                    {
                      label: stats.fact.observedArrivals,
                      value: arrivals.format(value.arrivals),
                    },
                    {
                      label: outlook.year.source,
                      value: value.source === "own" ? outlook.year.own : outlook.year.finals,
                    },
                  ]),
            ],
          };
        }}
        onPick={(index) => {
          const day = days[index];
          if (day !== undefined) onPick(day);
        }}
      >
        {({ width, cursor }) => {
          const cell = cellOf(width);
          const height = 2 * bandHeight(cell) - BAND_GAP;
          return (
            <svg
              width={width}
              height={height}
              viewBox={`0 0 ${width} ${height}`}
              aria-hidden="true"
              className="block cursor-pointer"
            >
              {days.map((day, index) => {
                if (day > last) return null;
                return (
                  <DaySquare
                    key={day}
                    day={day}
                    box={boxOf(width, index)}
                    value={values.get(day)}
                    bounds={bounds}
                    active={cursor === index}
                  />
                );
              })}
              {monthStarts.map(({ day, week }) => (
                <text
                  key={day}
                  x={LEFT + (week % PER_BAND) * cell + 1}
                  y={Math.floor(week / PER_BAND) * bandHeight(cell) + 11}
                  fontSize={11}
                  fill="var(--gl-ink-muted)"
                >
                  {monthName(day, locale)}
                </text>
              ))}
              {[0, 1].flatMap((band) =>
                [0, 2, 4].map((weekday) => (
                  <text
                    key={`${band}-${weekday}`}
                    x={0}
                    y={band * bandHeight(cell) + MONTHS + (weekday + 0.5) * cell + 4}
                    fontSize={10}
                    fill="var(--gl-ink-muted)"
                  >
                    {weekdayName(weekday, locale, "short")}
                  </text>
                )),
              )}
            </svg>
          );
        }}
      </MarkFrame>
      <HeatLegend bounds={bounds} missing={outlook.scale.missing} />
    </div>
  );
}
