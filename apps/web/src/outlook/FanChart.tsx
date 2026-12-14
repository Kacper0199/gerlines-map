import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { useLocale } from "@gerlines/i18n/react";
import { ChartFrame, type Plot } from "../stats/charts/frame.tsx";
import { formatDay, percentTick } from "../stats/format.ts";
import { percentOf } from "../stats/model.ts";
import {
  fanHorizons,
  forecastSpans,
  isMiss,
  type NetworkDay,
  type NetworkEntity,
  placeAcross,
  Q,
  shareDomain,
} from "./fan-model.ts";

const HEIGHT = 226;
const LEFT = 40;
const RIGHT = 12;

const plotOf = (width: number): Plot => ({
  left: LEFT,
  top: 10,
  width: Math.max(60, width - LEFT - RIGHT),
  height: 190,
});

type Point = readonly [x: number, y: number];
const line = (points: readonly Point[]) =>
  points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L");
const area = (upper: readonly Point[], lower: readonly Point[]) =>
  `M${line(upper)}L${line([...lower].reverse())}Z`;

const ANCHORS = ["start", "middle", "end"] as const;

function DayTicks({ days, xs, y }: { days: readonly string[]; xs: readonly number[]; y: number }) {
  const locale = useLocale();
  return days.map((day, place) => (
    <text
      key={day}
      x={xs[place]}
      y={y}
      textAnchor={ANCHORS[place]}
      className="num"
      fontSize={11}
      fill="var(--gl-ink-muted)"
    >
      {formatDay(day, locale, "short")}
    </text>
  ));
}

/** The observed days with the range forecast the day before each, and the fan after the last of them. */
export function FanChart({
  entity,
  history,
}: {
  entity: NetworkEntity;
  history: readonly NetworkDay[];
}) {
  const { outlook, stats } = useOutlookCopy();
  const locale = useLocale();
  const { fan } = outlook;
  const horizons = fanHorizons(entity);
  const count = history.length + horizons.length;
  const { low, high } = shareDomain([
    ...history.flatMap((day) => [
      day.share,
      ...(day.dayAhead === null ? [] : [day.dayAhead.low, day.dayAhead.high]),
    ]),
    ...horizons.flatMap((horizon) => [
      horizon.quantiles[Q.p10] ?? 0,
      horizon.quantiles[Q.p90] ?? 1,
    ]),
  ]);
  const percent = (share: number | null | undefined) => percentOf(share ?? null, locale) ?? "";
  const ticks = [low, (low + high) / 2, high];
  const xOf = (plot: Plot, index: number) =>
    plot.left + placeAcross(index, history.length, horizons.length) * plot.width;
  return (
    <ChartFrame
      label={fan.chart}
      hint={fan.hint}
      count={count}
      plotOf={plotOf}
      anchorOf={(width, index) => xOf(plotOf(width), index)}
      indexAt={(offset, plot) => {
        const distances = Array.from({ length: count }, (_, index) =>
          Math.abs(xOf(plot, index) - plot.left - offset),
        );
        return distances.indexOf(Math.min(...distances));
      }}
      tipAt={(index) => {
        const day = history[index];
        if (day !== undefined) {
          const made = day.dayAhead;
          return {
            title: formatDay(day.day, locale),
            rows: [
              { label: fan.outcome, value: percent(day.share) },
              ...(made === null
                ? [{ label: fan.median, value: fan.noForecast }]
                : [
                    { label: fan.median, value: percent(made.median) },
                    {
                      label: isMiss(day) ? fan.miss : fan.inside,
                      value: stats.period.range(percent(made.low), percent(made.high)),
                    },
                  ]),
            ],
          };
        }
        const horizon = horizons[index - history.length];
        if (horizon === undefined) return { title: "", rows: [] };
        const at = (place: number) => percent(horizon.quantiles[place]);
        return {
          title: formatDay(horizon.targetDay, locale),
          rows: [
            { label: fan.forecast, value: at(Q.p50) },
            { label: fan.band50, value: stats.period.range(at(Q.p25), at(Q.p75)) },
            { label: fan.band80, value: stats.period.range(at(Q.p10), at(Q.p90)) },
          ],
        };
      }}
    >
      {({ width, plot, cursor }) => {
        const yOf = (share: number) => plot.top + plot.height * (1 - (share - low) / (high - low));
        const at = (index: number, share: number): Point => [xOf(plot, index), yOf(share)];
        const lastDay = history.at(-1);
        const start = lastDay === undefined ? [] : [at(history.length - 1, lastDay.share)];
        const edge = (place: number) => [
          ...start,
          ...horizons.map((horizon, index) =>
            at(history.length + index, horizon.quantiles[place] ?? low),
          ),
        ];
        const dayTicks = [0, Math.floor((history.length - 1) / 2), count - 1].filter(
          (index, place, all) => index >= 0 && all.indexOf(index) === place,
        );
        const dayAt = (index: number) =>
          history[index]?.day ?? horizons[index - history.length]?.targetDay;
        return (
          <svg
            width={width}
            height={HEIGHT}
            viewBox={`0 0 ${width} ${HEIGHT}`}
            aria-hidden="true"
            className="block"
          >
            {ticks.map((value) => (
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
            {forecastSpans(history).map((span) => (
              <path
                key={span.from}
                data-slot="forecast-band"
                d={area(
                  span.days.map((day, index) => at(span.from + index, day.dayAhead?.high ?? 0)),
                  span.days.map((day, index) => at(span.from + index, day.dayAhead?.low ?? 0)),
                )}
                fill="var(--gl-ink)"
                opacity={0.13}
              />
            ))}
            {horizons.length === 0 ? null : (
              <g data-slot="fan">
                <path d={area(edge(Q.p90), edge(Q.p10))} fill="var(--gl-ink)" opacity={0.16} />
                <path d={area(edge(Q.p75), edge(Q.p25))} fill="var(--gl-ink)" opacity={0.26} />
                <path
                  d={`M${line(edge(Q.p50))}`}
                  fill="none"
                  stroke="var(--gl-ink)"
                  strokeWidth={2}
                  strokeDasharray="4 3"
                />
              </g>
            )}
            {history.length < 2 ? null : (
              <path
                d={`M${line(history.map((day, index) => at(index, day.share)))}`}
                fill="none"
                stroke="var(--gl-ink)"
                strokeWidth={1.5}
                strokeLinejoin="round"
              />
            )}
            {history.map((day, index) => {
              const miss = isMiss(day);
              if (!miss && index !== cursor && index !== history.length - 1) return null;
              const [cx, cy] = at(index, day.share);
              return (
                <circle
                  key={day.day}
                  data-miss={miss}
                  cx={cx}
                  cy={cy}
                  r={4}
                  fill={miss ? "var(--gl-delay-major)" : "var(--gl-ink)"}
                  stroke="var(--gl-surface)"
                  strokeWidth={1.5}
                />
              );
            })}
            {cursor === null ? null : (
              <line
                x1={xOf(plot, cursor)}
                x2={xOf(plot, cursor)}
                y1={plot.top}
                y2={plot.top + plot.height}
                stroke="var(--gl-passed)"
              />
            )}
            <DayTicks
              days={dayTicks.flatMap((index) => dayAt(index) ?? [])}
              xs={[plot.left, xOf(plot, dayTicks[1] ?? 0), plot.left + plot.width]}
              y={plot.top + plot.height + 18}
            />
          </svg>
        );
      }}
    </ChartFrame>
  );
}

export function FanLegend({ fan: drawn }: { fan: boolean }) {
  const { fan } = useOutlookCopy().outlook;
  const items = [
    { label: fan.outcome, mark: <span className="h-0.5 w-4 bg-ink" /> },
    { label: fan.band80, mark: <span className="h-3 w-4 rounded-[2px] bg-ink/16" /> },
    ...(drawn
      ? [
          {
            label: fan.band50,
            mark: (
              <span className="flex h-3 w-4 items-center overflow-hidden rounded-[2px] bg-ink/16">
                <span className="h-1.5 w-full bg-ink/26" />
              </span>
            ),
          },
        ]
      : []),
    { label: fan.miss, mark: <span className="size-2 rounded-full bg-(--gl-delay-major)" /> },
  ];
  return (
    <ul className="type-caption flex flex-wrap gap-x-4 gap-y-1 text-ink-muted">
      {items.map(({ label, mark }) => (
        <li key={label} className="flex items-center gap-1.5">
          <span aria-hidden="true" className="flex items-center">
            {mark}
          </span>
          {label}
        </li>
      ))}
    </ul>
  );
}
