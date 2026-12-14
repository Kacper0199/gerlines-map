import type { AssistantDataParts } from "@gerlines/assistant-contract";
import { useAssistantCopy } from "@gerlines/i18n/assistant";
import { ChartFrame } from "../../stats/charts/frame.tsx";
import { barExtent, barSpan, type ChartPoint, linePath, linePoints } from "./chart-scale.ts";

type Chart = AssistantDataParts["chart"];

function Bars({ chart }: { chart: Chart }) {
  const copy = useAssistantCopy();
  const extent = barExtent(chart.points, chart.unit);
  return (
    <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
      {chart.points.map((point) => {
        const span = point.value === null ? null : barSpan(point.value, extent);
        return (
          <li key={point.label} className="flex flex-col gap-1">
            <div className="flex items-baseline justify-between gap-3 text-[14px] leading-tight">
              <span className="min-w-0">{point.label}</span>
              {point.value === null ? (
                <span className="shrink-0 text-[13px] text-ink-muted">{copy.noData}</span>
              ) : (
                <span className="num shrink-0 text-[13px]">{point.text}</span>
              )}
            </div>
            <div
              aria-hidden="true"
              className="relative h-1.5 overflow-hidden rounded-[3px] bg-raised"
            >
              {span === null ? null : (
                <span
                  className="absolute inset-y-0 rounded-[3px] bg-ink-muted"
                  style={{ left: `${span.left}%`, width: `${span.width}%` }}
                />
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

const HEIGHT = 132;
const TOP = 8;
const AXIS = 22;

function extreme(points: readonly ChartPoint[], pick: (a: number, b: number) => boolean) {
  return points.reduce<ChartPoint | null>(
    (best, point) =>
      point.value !== null && (best?.value == null || pick(point.value, best.value)) ? point : best,
    null,
  );
}

/** The axis names only texts the service rendered: the highest and the lowest point, the first and the last label. */
function Line({ chart }: { chart: Chart }) {
  const copy = useAssistantCopy();
  const { points } = chart;
  const high = extreme(points, (a, b) => a > b);
  const low = extreme(points, (a, b) => a < b);
  const gutter = Math.max(high?.text.length ?? 0, low?.text.length ?? 0) * 7 + 8;
  const plotOf = (width: number) => ({
    left: gutter,
    top: TOP,
    width: Math.max(1, width - gutter),
    height: HEIGHT - TOP - AXIS,
  });
  return (
    <ChartFrame
      label={chart.title ?? copy.valueLabel}
      hint={copy.chartHint}
      count={points.length}
      plotOf={plotOf}
      anchorOf={(width, index) => {
        const plot = plotOf(width);
        return plot.left + (plot.width / points.length) * (index + 0.5);
      }}
      tipAt={(index) => {
        const point = points[index];
        const value = point?.value == null ? copy.noData : point.text;
        return { title: point?.label ?? "", rows: [{ label: copy.valueLabel, value }] };
      }}
    >
      {({ width, plot, cursor }) => {
        const places = linePoints(points, plot.width, plot.height);
        const at = cursor === null ? null : places[cursor];
        return (
          <svg aria-hidden="true" width={width} height={HEIGHT} className="block">
            <g transform={`translate(${plot.left} ${plot.top})`}>
              <path
                d={`M0 0H${plot.width}M0 ${plot.height}H${plot.width}`}
                className="stroke-hairline"
              />
              <path
                d={linePath(places)}
                fill="none"
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                className="stroke-ink-muted"
              />
              {at ? <circle cx={at.x} cy={at.y} r={4} className="fill-ink" /> : null}
            </g>
            <g className="num fill-ink-muted text-[11px]">
              <text x={plot.left - 8} y={plot.top + 4} textAnchor="end">
                {high?.text}
              </text>
              <text x={plot.left - 8} y={plot.top + plot.height + 4} textAnchor="end">
                {low === high ? "" : low?.text}
              </text>
              <text x={plot.left} y={HEIGHT - 4}>
                {points[0]?.label}
              </text>
              <text x={width} y={HEIGHT - 4} textAnchor="end">
                {points.length > 1 ? points.at(-1)?.label : ""}
              </text>
            </g>
          </svg>
        );
      }}
    </ChartFrame>
  );
}

export function AnswerChart({ chart }: { chart: Chart }) {
  return (
    <figure className="m-0 flex flex-col gap-2.5">
      {chart.title === null ? null : <figcaption className="type-label">{chart.title}</figcaption>}
      {chart.kind === "bar" ? <Bars chart={chart} /> : <Line chart={chart} />}
    </figure>
  );
}
