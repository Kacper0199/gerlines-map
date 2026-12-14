import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { useLocale } from "@gerlines/i18n/react";
import { numberFormat } from "../format.ts";
import { LATE_FILL } from "../heat.ts";
import { percentOf } from "../model.ts";
import { type RiverHour, worstHour } from "../rhythm-model.ts";
import { ChartFrame, type Plot } from "./frame.tsx";
import { niceCount, riverBands } from "./geometry.ts";
import { hourName } from "./HourChart.tsx";

const HEIGHT = 190;
const LEFT = 48;
const RIGHT = 6;

const plotOf = (width: number): Plot => ({
  left: LEFT,
  top: 10,
  width: Math.max(60, width - LEFT - RIGHT),
  height: 154,
});

const PARTS = [
  { key: "late16", fill: LATE_FILL.late16 },
  { key: "late6", fill: LATE_FILL.late6 },
] as const;

const xOf = (plot: Plot, index: number) => plot.left + (index * plot.width) / 23;

/**
 * Late arrivals as one stream over the 24 hours, the worst delays on the baseline, and cancelled stops as a line of
 * their own: they were never observed, so they are no part of the stream.
 */
export function DelayRiver({ hours }: { hours: readonly RiverHour[] }) {
  const { outlook, stats } = useOutlookCopy();
  const locale = useLocale();
  const count = numberFormat(locale, 0);
  const { rhythm } = outlook;
  const top = niceCount(
    Math.max(1, ...hours.flatMap((entry) => [entry.late6 + entry.late16, entry.cancelled])),
  );
  const worst = worstHour(hours);
  return (
    <div className="flex flex-col gap-2">
      <ChartFrame
        label={rhythm.river}
        hint={stats.chartHint}
        count={24}
        plotOf={plotOf}
        anchorOf={(width, index) => xOf(plotOf(width), index)}
        indexAt={(offset, plot) => Math.round((offset / plot.width) * 23)}
        tipAt={(index) => {
          const entry = hours[index];
          const from = hourName(index);
          const title = stats.period.range(from, from.replace(":00", ":59"));
          if (entry === undefined) {
            return { title, rows: [{ label: rhythm.observed, value: outlook.scale.missing }] };
          }
          return {
            title,
            rows: [
              { label: rhythm.cancelled, value: count.format(entry.cancelled) },
              { label: rhythm.late6, value: count.format(entry.late6) },
              { label: rhythm.late16, value: count.format(entry.late16) },
              {
                label: rhythm.punctual,
                value:
                  percentOf(entry.observed === 0 ? null : entry.under6 / entry.observed, locale) ??
                  outlook.scale.missing,
              },
            ],
          };
        }}
      >
        {({ width, plot, cursor }) => {
          const yOf = (value: number) => plot.top + plot.height * (1 - value / top);
          return (
            <svg
              width={width}
              height={HEIGHT}
              viewBox={`0 0 ${width} ${HEIGHT}`}
              aria-hidden="true"
              className="block"
            >
              {[0, top / 2, top].map((value) => (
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
                    {count.format(value)}
                  </text>
                </g>
              ))}
              {riverBands(
                PARTS.map((part) => hours.map((entry) => entry[part.key])),
                (index) => xOf(plot, index),
                yOf,
              ).map((d, index) => (
                <path
                  key={PARTS[index]?.key}
                  data-part={PARTS[index]?.key}
                  d={d}
                  fill={PARTS[index]?.fill}
                  stroke="var(--gl-surface)"
                  strokeWidth={1.5}
                  strokeLinejoin="round"
                />
              ))}
              <path
                data-part="cancelled"
                d={`M${hours.map((entry, index) => `${xOf(plot, index).toFixed(1)} ${yOf(entry.cancelled).toFixed(1)}`).join("L")}`}
                fill="none"
                stroke="var(--gl-ink)"
                strokeWidth={2}
                strokeLinejoin="round"
              />
              {cursor === null ? null : (
                <line
                  x1={xOf(plot, cursor)}
                  x2={xOf(plot, cursor)}
                  y1={plot.top}
                  y2={plot.top + plot.height}
                  stroke="var(--gl-ink)"
                />
              )}
              {[0, 6, 12, 18, 23].map((hour) => (
                <text
                  key={hour}
                  x={xOf(plot, hour)}
                  y={plot.top + plot.height + 16}
                  textAnchor={hour === 0 ? "start" : hour === 23 ? "end" : "middle"}
                  className="num"
                  fontSize={11}
                  fill="var(--gl-ink-muted)"
                >
                  {hourName(hour)}
                </text>
              ))}
            </svg>
          );
        }}
      </ChartFrame>
      <ul className="type-caption flex flex-wrap gap-x-4 gap-y-1 text-ink-muted">
        {[...PARTS].reverse().map((part) => (
          <li key={part.key} className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="size-2.5 rounded-[3px]"
              style={{ backgroundColor: part.fill }}
            />
            {rhythm[part.key]}
          </li>
        ))}
        <li className="flex items-center gap-1.5">
          <span aria-hidden="true" className="h-0.5 w-4 bg-ink" />
          {rhythm.cancelled}
        </li>
      </ul>
      {worst === null ? null : (
        <p className="type-label">
          {rhythm.worst(
            hourName(worst.hour),
            percentOf(worst.under6 / worst.observed, locale) ?? "",
          )}
        </p>
      )}
    </div>
  );
}
