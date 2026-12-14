import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { useLocale } from "@gerlines/i18n/react";
import { numberFormat, weekdayName } from "../format.ts";
import { heatBounds, heatColour, heatLevel } from "../heat.ts";
import { percentOf } from "../model.ts";
import type { WeekCell } from "../rhythm-model.ts";
import { HeatLegend } from "./HeatLegend.tsx";
import { hourName } from "./HourChart.tsx";
import { MarkFrame } from "./mark-frame.tsx";

const LEFT = 30;
const ROW = 20;
const GAP = 2;
const HEIGHT = ROW * 7 + 18;

const bandOf = (width: number) => (width - LEFT) / 24;

function stepCell(index: number, key: string): number | null {
  const moves: Record<string, number> = {
    ArrowLeft: index % 24 === 0 ? 0 : -1,
    ArrowRight: index % 24 === 23 ? 0 : 1,
    ArrowUp: -24,
    ArrowDown: 24,
  };
  const next = index + (moves[key] ?? 0);
  return next < 0 || next > 167 ? null : next;
}

export function WeekGrid({ cells }: { cells: readonly WeekCell[] }) {
  const { outlook, delay } = useOutlookCopy();
  const locale = useLocale();
  const bounds = heatBounds(cells.flatMap((cell) => (cell.share === null ? [] : [cell.share])));
  return (
    <div className="flex flex-col gap-2">
      <MarkFrame
        label={outlook.rhythm.grid}
        hint={outlook.rhythm.gridHint}
        first={0}
        boxOf={(width, index) => ({
          x: LEFT + (index % 24) * bandOf(width),
          y: Math.floor(index / 24) * ROW,
          width: bandOf(width),
          height: ROW,
        })}
        indexAt={(width, x, y) => {
          const hour = Math.floor((x - LEFT) / bandOf(width));
          const weekday = Math.floor(y / ROW);
          return hour < 0 || hour > 23 || weekday < 0 || weekday > 6 ? null : weekday * 24 + hour;
        }}
        step={stepCell}
        tipAt={(index) => {
          const cell = cells[index];
          if (cell === undefined) return null;
          return {
            title: `${weekdayName(cell.weekday, locale, "long")} ${hourName(cell.hour)}`,
            rows: [
              {
                label: outlook.rhythm.punctual,
                value: percentOf(cell.share, locale) ?? delay.noData,
              },
              {
                label: outlook.rhythm.observed,
                value: numberFormat(locale, 0).format(cell.observed),
              },
              { label: outlook.rhythm.days, value: String(cell.days) },
            ],
          };
        }}
      >
        {({ width, cursor }) => {
          const band = bandOf(width);
          return (
            <svg
              width={width}
              height={HEIGHT}
              viewBox={`0 0 ${width} ${HEIGHT}`}
              aria-hidden="true"
              className="block"
            >
              {cells.map((cell, index) => (
                <rect
                  key={`${cell.weekday}-${cell.hour}`}
                  data-share={cell.share?.toFixed(4)}
                  x={LEFT + cell.hour * band + GAP / 2}
                  y={cell.weekday * ROW + GAP / 2}
                  width={Math.max(1, band - GAP)}
                  height={ROW - GAP}
                  rx={3}
                  fill={
                    cell.share === null
                      ? "none"
                      : heatColour(heatLevel(cell.share, bounds), bounds.length + 1)
                  }
                  stroke={
                    cursor === index
                      ? "var(--gl-ink)"
                      : cell.share === null
                        ? "var(--gl-hairline)"
                        : "none"
                  }
                  strokeWidth={cursor === index ? 1.5 : 1}
                />
              ))}
              {Array.from({ length: 7 }, (_, weekday) => (
                <text
                  key={weekdayName(weekday, locale, "long")}
                  x={0}
                  y={weekday * ROW + ROW / 2 + 4}
                  fontSize={11}
                  fill="var(--gl-ink-muted)"
                >
                  {weekdayName(weekday, locale, "short")}
                </text>
              ))}
              {[0, 3, 6, 9, 12, 15, 18, 21].map((hour) => (
                <text
                  key={hour}
                  x={LEFT + (hour + 0.5) * band}
                  y={HEIGHT - 4}
                  textAnchor="middle"
                  className="num"
                  fontSize={11}
                  fill="var(--gl-ink-muted)"
                >
                  {String(hour).padStart(2, "0")}
                </text>
              ))}
            </svg>
          );
        }}
      </MarkFrame>
      <HeatLegend bounds={bounds} missing={outlook.scale.few} />
    </div>
  );
}
