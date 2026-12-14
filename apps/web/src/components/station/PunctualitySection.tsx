import { LOCALE_TAGS } from "@gerlines/i18n";
import { useFormatters, useLocale } from "@gerlines/i18n/react";
import { type StationCardCopy, useStationCardCopy } from "@gerlines/i18n/station-card";
import { Button, Skeleton } from "@gerlines/ui";
import { StatisticsIcon } from "@gerlines/ui/icons";
import { type KeyboardEvent, useState } from "react";
import { percentTick } from "../../stats/format.ts";
import { openStatistics } from "../../stats/StatsEntry.tsx";
import { Muted, Section } from "./Section.tsx";
import { type PunctualityDay, shareOfAll } from "./signals-model.ts";
import type { PunctualityWeek } from "./use-punctuality.ts";

const LABEL_WIDTH = 34;
const CELL = 13;
const ROW = 17;
const WIDTH = LABEL_WIDTH + 24 * CELL;

/** Five steps of one red, more of it the more arrivals are late; the same on a light and a dark panel. */
const STEPS: readonly (readonly [number, number])[] = [
  [0.95, 8],
  [0.85, 24],
  [0.75, 44],
  [0.6, 68],
  [0, 100],
];

function fillOf(share: number): string {
  const strength = STEPS.find(([from]) => share >= from)?.[1] ?? 100;
  return `color-mix(in oklab, var(--gl-delay-major-text) ${strength}%, var(--gl-neutral))`;
}

interface Cell {
  readonly day: number;
  readonly hour: number;
}

const MOVES: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
};

function useCellText(days: readonly PunctualityDay[], copy: StationCardCopy) {
  const locale = useLocale();
  const { count } = useFormatters();
  const weekday = new Intl.DateTimeFormat(LOCALE_TAGS[locale], {
    timeZone: "UTC",
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  return ({ day, hour }: Cell): string => {
    const row = days[day];
    if (!row) return "";
    const name = weekday.format(Date.parse(`${row.day}T00:00:00Z`));
    const from = `${hour}:00`;
    const to = `${hour + 1}:00`;
    const cell = row.hours[hour];
    return cell
      ? copy.punctualityCell(name, from, to, percentTick(cell.share, locale), count(cell.arrivals))
      : copy.punctualityEmpty(name, from, to);
  };
}

function Grid({ days }: { days: readonly PunctualityDay[] }) {
  const copy = useStationCardCopy();
  const locale = useLocale();
  const textOf = useCellText(days, copy);
  const [cell, setCell] = useState<Cell | null>(null);
  const short = new Intl.DateTimeFormat(LOCALE_TAGS[locale], { timeZone: "UTC", weekday: "short" });
  const height = days.length * ROW + 14;
  const onKeyDown = (event: KeyboardEvent) => {
    const move = MOVES[event.key];
    if (!move) return;
    event.preventDefault();
    const from = cell ?? { day: 0, hour: 0 };
    setCell({
      day: Math.max(0, Math.min(days.length - 1, from.day + move[0])),
      hour: Math.max(0, Math.min(23, from.hour + move[1])),
    });
  };
  return (
    <figure className="m-0 flex flex-col gap-2">
      <svg
        viewBox={`0 0 ${WIDTH} ${height}`}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the arrow keys read the cells one by one
        tabIndex={0}
        role="application"
        aria-label={copy.punctualityBody}
        onKeyDown={onKeyDown}
        onFocus={() => setCell((held) => held ?? { day: 0, hour: 8 })}
        onBlur={() => setCell(null)}
        onPointerLeave={() => setCell(null)}
        className="focus-ring block w-full rounded-sm"
      >
        {days.map((day, row) => (
          <g key={day.day}>
            <text x={0} y={row * ROW + 12} className="fill-ink-muted text-[11px]">
              {short.format(Date.parse(`${day.day}T00:00:00Z`))}
            </text>
            {day.hours.map((held, hour) => (
              <rect
                key={hour}
                x={LABEL_WIDTH + hour * CELL + 0.75}
                y={row * ROW + 0.75}
                width={CELL - 1.5}
                height={ROW - 1.5}
                rx={2.5}
                onPointerEnter={() => setCell({ day: row, hour })}
                className={held === null ? "fill-transparent stroke-hairline" : undefined}
                style={held === null ? undefined : { fill: fillOf(held.share) }}
              />
            ))}
          </g>
        ))}
        {cell === null ? null : (
          <rect
            x={LABEL_WIDTH + cell.hour * CELL}
            y={cell.day * ROW}
            width={CELL}
            height={ROW}
            rx={3}
            strokeWidth={1.5}
            className="pointer-events-none fill-none stroke-ink"
          />
        )}
        {[0, 6, 12, 18].map((hour) => (
          <text
            key={hour}
            x={LABEL_WIDTH + hour * CELL + 1}
            y={height - 2}
            className="num fill-ink-muted text-[10px]"
          >
            {hour}
          </text>
        ))}
      </svg>
      <figcaption className="flex min-h-[2.8em] flex-col justify-start text-[12px] text-ink-muted leading-[1.4]">
        {cell === null ? (
          <span className="flex items-center gap-1.5">
            {copy.punctualityHigh}
            {STEPS.map(([from]) => (
              <span
                key={from}
                aria-hidden="true"
                className="h-2.5 w-4 rounded-[2px]"
                style={{ background: fillOf(from) }}
              />
            ))}
            {copy.punctualityLow}
          </span>
        ) : (
          <span role="status" className="text-ink">
            {textOf(cell)}
          </span>
        )}
      </figcaption>
    </figure>
  );
}

/** When trains are on time here: the last seven finished days by the hour, from the recorded arrivals. */
export function PunctualitySection({ week }: { week: PunctualityWeek }) {
  const copy = useStationCardCopy();
  const locale = useLocale();
  const { days, phase } = week;
  const share = shareOfAll(days);
  return (
    <Section
      icon={StatisticsIcon}
      title={copy.punctuality}
      summary={
        share !== null ? (
          <span className="num font-semibold text-ink">{percentTick(share, locale)}</span>
        ) : phase === "loading" ? undefined : (
          copy.noData
        )
      }
    >
      {phase === "loading" ? (
        <div role="status">
          <span className="sr-only">{copy.loading}</span>
          <Skeleton className="h-32" />
        </div>
      ) : phase === "error" ? (
        <Muted>{copy.failed}</Muted>
      ) : share === null ? (
        <Muted>{copy.punctualityNone}</Muted>
      ) : (
        <>
          <Muted>{copy.punctualityBody}</Muted>
          <Grid days={days} />
        </>
      )}
      <Button variant="secondary" className="self-start" onClick={openStatistics}>
        {copy.allStats}
      </Button>
    </Section>
  );
}
