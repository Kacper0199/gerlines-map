import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { useLocale } from "@gerlines/i18n/react";
import { ChartFrame, type Plot } from "../stats/charts/frame.tsx";
import { percentTick } from "../stats/format.ts";
import { percentOf } from "../stats/model.ts";
import { curveUntil, type DurationClass, timeText } from "./duration-model.ts";

const HEIGHT = 176;
const LIMIT = 360;
const TICKS = [0, 60, 120, 180, 240, 300, 360];

const plotOf = (width: number): Plot => ({
  left: 38,
  top: 8,
  width: Math.max(60, width - 38 - 12),
  height: 142,
});

/** The share of completed disruptions still going after so many minutes, up to six hours. */
export function SurvivalChart({ entry }: { entry: DurationClass }) {
  const { outlook } = useOutlookCopy();
  const locale = useLocale();
  const { duration, time } = outlook;
  const points = curveUntil(entry.survival, LIMIT);
  const xOf = (plot: Plot, minutes: number) => plot.left + (minutes / LIMIT) * plot.width;
  return (
    <ChartFrame
      label={duration.curve}
      hint={outlook.fan.hint}
      count={points.length}
      plotOf={plotOf}
      anchorOf={(width, index) => xOf(plotOf(width), points[index]?.minutes ?? 0)}
      indexAt={(offset, plot) => {
        const minutes = (offset / plot.width) * LIMIT;
        const distances = points.map((point) => Math.abs(point.minutes - minutes));
        return distances.indexOf(Math.min(...distances));
      }}
      tipAt={(index) => {
        const point = points[index];
        if (point === undefined) return { title: "", rows: [] };
        return {
          title: duration.after(timeText(point.minutes, time)),
          rows: [{ label: duration.curve, value: percentOf(point.share, locale) ?? "" }],
        };
      }}
    >
      {({ width, plot, cursor }) => {
        const yOf = (share: number) => plot.top + plot.height * (1 - share);
        const path = points
          .map((point) => `${xOf(plot, point.minutes).toFixed(1)} ${yOf(point.share).toFixed(1)}`)
          .join("L");
        const held = cursor === null ? undefined : points[cursor];
        const median = entry.quantiles.p50;
        return (
          <svg
            width={width}
            height={HEIGHT}
            viewBox={`0 0 ${width} ${HEIGHT}`}
            aria-hidden="true"
            className="block"
          >
            {[0, 0.5, 1].map((value) => (
              <g key={value}>
                <line
                  x1={plot.left}
                  x2={plot.left + plot.width}
                  y1={yOf(value)}
                  y2={yOf(value)}
                  stroke="var(--gl-hairline)"
                />
                <text
                  x={plot.left - 6}
                  y={yOf(value) + 4}
                  textAnchor="end"
                  className="num"
                  fontSize={11}
                  fill="var(--gl-ink-muted)"
                >
                  {percentTick(value, locale)}
                </text>
              </g>
            ))}
            <path
              d={`M${path}L${xOf(plot, points.at(-1)?.minutes ?? 0).toFixed(1)} ${yOf(0)}L${plot.left} ${yOf(0)}Z`}
              fill="var(--gl-ink)"
              opacity={0.1}
            />
            <path
              d={`M${path}`}
              fill="none"
              stroke="var(--gl-ink)"
              strokeWidth={2}
              strokeLinejoin="round"
            />
            {median > LIMIT ? null : (
              <g>
                <line
                  x1={xOf(plot, median)}
                  x2={xOf(plot, median)}
                  y1={yOf(0.5)}
                  y2={yOf(0)}
                  stroke="var(--gl-ink-muted)"
                />
                <circle
                  cx={xOf(plot, median)}
                  cy={yOf(0.5)}
                  r={4}
                  fill="var(--gl-ink)"
                  stroke="var(--gl-surface)"
                  strokeWidth={2}
                />
                <text
                  x={xOf(plot, median) + 8}
                  y={yOf(0.5) - 8}
                  className="num"
                  fontSize={12}
                  fontWeight={600}
                  fill="var(--gl-ink)"
                >
                  {timeText(median, time)}
                </text>
              </g>
            )}
            {held === undefined ? null : (
              <circle
                cx={xOf(plot, held.minutes)}
                cy={yOf(held.share)}
                r={4}
                fill="var(--gl-surface)"
                stroke="var(--gl-ink)"
                strokeWidth={2}
              />
            )}
            {TICKS.map((minutes) => (
              <text
                key={minutes}
                x={xOf(plot, minutes)}
                y={HEIGHT - 8}
                textAnchor={minutes === 0 ? "start" : "middle"}
                className="num"
                fontSize={11}
                fill="var(--gl-ink-muted)"
              >
                {minutes === 0 ? "0" : timeText(minutes, { ...time, min: () => time.h("1") })}
              </text>
            ))}
          </svg>
        );
      }}
    </ChartFrame>
  );
}
