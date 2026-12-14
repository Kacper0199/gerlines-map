import { useLocale } from "@gerlines/i18n/react";
import { useStatsCopy } from "@gerlines/i18n/stats";
import type { StatsDelayBin } from "@gerlines/schema/stats";
import { wholeDelayMinutes } from "../../modes/delay.ts";
import { numberFormat } from "../format.ts";
import {
  bandScale,
  type DelayBand,
  delayBands,
  isTinyShare,
  percentNumber,
  percentOf,
  percentSign,
  signedMinutes,
} from "../model.ts";
import { ChartFrame, type Plot } from "./frame.tsx";
import { bandColumns, bandHeight, columnPath, labelX } from "./geometry.ts";

const HEIGHT = 142;
const CAP_SPACE = 18;
const PLOT_HEIGHT = 96;
const AXIS_GAP = 16;
const CHAR_PX = 6.6;
/** Under this many observed stops a share says more than the data does, so the caps show counts. */
export const FEW_STOPS = 30;

type StatsCopy = ReturnType<typeof useStatsCopy>;

export function binTitle(bin: StatsDelayBin, copy: StatsCopy): string {
  const minutes = (seconds: number) => signedMinutes(wholeDelayMinutes(seconds));
  if (bin.fromS === null) {
    return bin.toS === null ? "" : copy.stats.delay.binBelow(minutes(bin.toS));
  }
  return bin.toS === null
    ? copy.stats.delay.binOpen(minutes(bin.fromS))
    : copy.stats.delay.binRange(minutes(bin.fromS), minutes(bin.toS));
}

/** The band in words, for the readout, the table and the accessible name. */
export function bandTitle(band: DelayBand, copy: StatsCopy): string {
  if (band.fromMin === null) return copy.stats.delay.band.early;
  if (band.toMin === null) return copy.stats.delay.binOpen(String(band.fromMin));
  return copy.stats.delay.binRange(String(band.fromMin), String(band.toMin));
}

/** The short tick under a column: the range with an en dash, the open end with a plus. */
export function bandTick(band: DelayBand, copy: StatsCopy): string {
  if (band.fromMin === null) return copy.stats.delay.band.early;
  if (band.toMin === null) return `${band.fromMin}+`;
  return `${band.fromMin}–${band.toMin}`;
}

function capText(band: DelayBand, few: boolean, locale: ReturnType<typeof useLocale>): string {
  if (few) return numberFormat(locale, 0).format(band.count);
  const sign = percentSign(locale);
  if (isTinyShare(band.share)) return `<${numberFormat(locale, 1).format(0.1)}${sign}`;
  return `${numberFormat(locale, 1).format(percentNumber(band.share))}${sign}`;
}

function plotOf(width: number): Plot {
  return { left: 0, top: CAP_SPACE, width: Math.max(140, width), height: PLOT_HEIGHT };
}

export function DelayCaption({ histogram }: { histogram: readonly StatsDelayBin[] }) {
  const copy = useStatsCopy();
  const locale = useLocale();
  const total = histogram.reduce((sum, bin) => sum + bin.count, 0);
  const formatted = numberFormat(locale, 0).format(total);
  return total < FEW_STOPS
    ? copy.stats.delay.band.few(total, formatted)
    : copy.stats.delay.band.caption(total, formatted);
}

export function DelayChart({ histogram }: { histogram: readonly StatsDelayBin[] }) {
  const copy = useStatsCopy();
  const locale = useLocale();
  const bands = delayBands(histogram);
  const total = bands.reduce((sum, band) => sum + band.count, 0);
  const few = total < FEW_STOPS;
  const values = bands.map((band) => (few ? band.count : band.share));
  const top = bandScale(values, few ? "count" : "share");
  const count = numberFormat(locale, 0);
  const tipAt = (index: number) => {
    const band = bands[index];
    if (band === undefined) return { title: "", rows: [] };
    return {
      title: bandTitle(band, copy),
      rows: [
        { label: copy.stats.fact.observed, value: count.format(band.count) },
        {
          label: copy.stats.delay.share,
          value: percentOf(band.share, locale, copy.stats.under) ?? "",
        },
      ],
    };
  };
  return (
    <div className="flex flex-col gap-2">
      <ChartFrame
        label={copy.stats.delay.title}
        hint={copy.stats.chartHint}
        count={bands.length}
        plotOf={plotOf}
        anchorOf={(width, index) =>
          bandColumns(bands.length, plotOf(width).width)[index]?.center ?? 0
        }
        tipAt={tipAt}
        floatingTip={false}
      >
        {({ width, plot, cursor }) => {
          const columns = bandColumns(bands.length, plot.width);
          const baseline = plot.top + plot.height;
          const hovered = cursor === null ? null : bands[cursor];
          return (
            <>
              <svg
                width={width}
                height={HEIGHT}
                viewBox={`0 0 ${width} ${HEIGHT}`}
                aria-hidden="true"
                className="block overflow-visible"
              >
                {cursor === null ? null : (
                  <rect
                    data-slot="band-hover"
                    x={columns[cursor]?.slotX ?? 0}
                    y={plot.top - CAP_SPACE}
                    width={columns[cursor]?.slotWidth ?? 0}
                    height={baseline - plot.top + CAP_SPACE}
                    rx={6}
                    fill="var(--gl-hairline)"
                    opacity={0.6}
                  />
                )}
                <line
                  x1={0}
                  x2={plot.width}
                  y1={baseline + 0.5}
                  y2={baseline + 0.5}
                  stroke="var(--gl-ink-muted)"
                  strokeOpacity={0.5}
                  strokeWidth={1}
                />
                {bands.map((band, index) => {
                  const column = columns[index];
                  if (column === undefined) return null;
                  const value = values[index] ?? 0;
                  const height = bandHeight(value, top, plot.height);
                  const cap = capText(band, few, locale);
                  const tick = bandTick(band, copy);
                  return (
                    <g key={band.key} data-band={band.key}>
                      {height > 0 ? (
                        <path
                          data-height={height.toFixed(2)}
                          d={columnPath(column.barX, baseline - height, column.barWidth, height, 4)}
                          fill={`var(--gl-delay-${band.className})`}
                        />
                      ) : null}
                      <text
                        x={labelX(column.center, cap.length * CHAR_PX, plot.width)}
                        y={baseline - height - 5}
                        textAnchor="middle"
                        className="num"
                        fontSize={11}
                        fill={band.count === 0 ? "var(--gl-ink-muted)" : "var(--gl-ink)"}
                      >
                        {cap}
                      </text>
                      <text
                        x={labelX(column.center, tick.length * CHAR_PX, plot.width)}
                        y={baseline + AXIS_GAP}
                        textAnchor="middle"
                        className={band.fromMin === null ? undefined : "num"}
                        fontSize={11}
                        fill="var(--gl-ink-muted)"
                      >
                        {tick}
                      </text>
                    </g>
                  );
                })}
              </svg>
              <p
                data-slot="band-readout"
                className="type-caption flex min-h-5 flex-wrap items-baseline gap-x-3 text-ink-muted"
              >
                {hovered === null || hovered === undefined ? (
                  copy.stats.delay.band.axis
                ) : (
                  <>
                    <span className="type-label text-ink">{bandTitle(hovered, copy)}</span>
                    <span>
                      {copy.stats.delay.band.stops(hovered.count, count.format(hovered.count))}
                    </span>
                    {few ? null : (
                      <span className="num text-ink">
                        {percentOf(hovered.share, locale, copy.stats.under)}
                      </span>
                    )}
                  </>
                )}
              </p>
            </>
          );
        }}
      </ChartFrame>
    </div>
  );
}
