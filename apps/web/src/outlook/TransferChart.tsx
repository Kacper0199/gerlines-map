import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { useLocale } from "@gerlines/i18n/react";
import { useId } from "react";
import { ChartFrame, type Plot } from "../stats/charts/frame.tsx";
import { columnPath } from "../stats/charts/geometry.ts";
import { numberFormat, percentTick } from "../stats/format.ts";
import { percentOf } from "../stats/model.ts";
import { gapsOf, type MinuteChance } from "./transfer-model.ts";

const HEIGHT = 178;
const TICKS = [1, 5, 10, 15, 20, 25, 30];

const plotOf = (width: number): Plot => ({
  left: 38,
  top: 8,
  width: Math.max(60, width - 38 - 4),
  height: 144,
});

/** The chance for every planned minute as columns, the chosen minute in full ink, minutes not shown hatched. */
export function TransferChart({
  minutes,
  planned,
}: {
  minutes: readonly MinuteChance[];
  planned: number;
}) {
  const { outlook, stats } = useOutlookCopy();
  const locale = useLocale();
  const hatch = useId();
  const { transfer } = outlook;
  const count = minutes.length;
  return (
    <ChartFrame
      label={transfer.chart}
      hint={stats.chartHint}
      count={count}
      plotOf={plotOf}
      anchorOf={(width, index) => {
        const plot = plotOf(width);
        return plot.left + ((index + 0.5) * plot.width) / count;
      }}
      tipAt={(index) => {
        const entry = minutes[index];
        if (entry === undefined) return { title: "", rows: [] };
        return {
          title: transfer.planned(String(entry.minute)),
          rows: [
            {
              label: transfer.held,
              value: percentOf(entry.chance, locale) ?? outlook.record.state.not_shown,
            },
            ...(entry.chance === null
              ? []
              : [{ label: transfer.pairs, value: numberFormat(locale, 0).format(entry.pairs) }]),
          ],
        };
      }}
    >
      {({ width, plot, cursor }) => {
        const band = plot.width / count;
        const base = plot.top + plot.height;
        const xOf = (minute: number) => plot.left + (minute - 1) * band;
        return (
          <svg
            width={width}
            height={HEIGHT}
            viewBox={`0 0 ${width} ${HEIGHT}`}
            aria-hidden="true"
            className="block"
          >
            <defs>
              <pattern
                id={hatch}
                width={6}
                height={6}
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <line y2={6} stroke="var(--gl-hairline-strong)" strokeWidth={1} opacity={0.6} />
              </pattern>
            </defs>
            {[0, 0.5, 1].map((value) => (
              <g key={value}>
                <line
                  x1={plot.left}
                  x2={plot.left + plot.width}
                  y1={base - value * plot.height}
                  y2={base - value * plot.height}
                  stroke="var(--gl-hairline)"
                />
                <text
                  x={plot.left - 6}
                  y={base - value * plot.height + 4}
                  textAnchor="end"
                  className="num"
                  fontSize={11}
                  fill="var(--gl-ink-muted)"
                >
                  {percentTick(value, locale)}
                </text>
              </g>
            ))}
            {gapsOf(minutes).map((gap) => (
              <rect
                key={gap.from}
                data-slot="not-shown"
                x={xOf(gap.from) + 1}
                y={plot.top}
                width={(gap.to - gap.from + 1) * band - 2}
                height={plot.height}
                rx={4}
                fill={`url(#${hatch})`}
              />
            ))}
            {minutes.map(({ minute, chance }, index) => {
              if (chance === null) return null;
              const height = chance * plot.height;
              const active = minute === planned || cursor === index;
              return (
                <path
                  key={minute}
                  data-minute={minute}
                  d={columnPath(xOf(minute) + 1, base - height, Math.max(1, band - 2), height, 3)}
                  fill="var(--gl-ink)"
                  opacity={active ? 1 : 0.32}
                />
              );
            })}
            {TICKS.map((minute) => (
              <text
                key={minute}
                x={xOf(minute) + band / 2}
                y={HEIGHT - 8}
                textAnchor="middle"
                className="num"
                fontSize={11}
                fill="var(--gl-ink-muted)"
              >
                {minute}
              </text>
            ))}
          </svg>
        );
      }}
    </ChartFrame>
  );
}
