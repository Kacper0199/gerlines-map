import { useBoardCopy } from "@gerlines/i18n/board";
import { useFormatters } from "@gerlines/i18n/react";
import type { StationBoardRow } from "@gerlines/schema/station-board";
import { cn } from "@gerlines/ui";
import { MINUTE_MS, type RibbonDot, ribbonOf, summaryOf } from "./model.ts";

const MINUTES = 60;
const RADIUS = 2.3;
const ROW = 5.4;
const AXIS = 16;
const HALF_LABEL = 18;

const TONE = {
  ok: "fill-delay-ok-text",
  minor: "fill-delay-minor-text",
  major: "fill-delay-major-text",
  severe: "fill-delay-severe-fill stroke-delay-major-text",
} as const;

function dotClass({ status }: RibbonDot): string {
  if (status.kind === "cancelled") return "fill-none stroke-delay-major-text";
  return status.kind === "none" ? "fill-none stroke-hairline-strong" : TONE[status.level];
}

/**
 * The hour ahead as one picture: every train a dot over the minute it is expected at, in the colour of its delay;
 * hollow without realtime, a red ring when cancelled. Trains drift to the left edge as the hour runs.
 */
export function HourRibbon({
  rows,
  fromMs,
  levels = 6,
  pitch = 6,
  className,
}: {
  rows: readonly StationBoardRow[];
  fromMs: number;
  /** Dots that fit in one minute's stack. */
  levels?: number;
  /** Width of a minute in dots' units: more makes smaller dots on a wide ribbon. */
  pitch?: number;
  className?: string;
}) {
  const copy = useBoardCopy();
  const { clock, count } = useFormatters();
  const dots = ribbonOf(rows, fromMs, MINUTES);
  const summary = summaryOf(rows);
  const most = Math.max(2, ...dots.map(({ level }) => level + 1));
  const shown = Math.min(levels, most);
  const height = shown * ROW + AXIS;
  const width = MINUTES * pitch;
  const ground = shown * ROW;
  const first = Math.ceil(fromMs / (10 * MINUTE_MS)) * 10 * MINUTE_MS;
  const ticks = Array.from({ length: 6 }, (_, index) => first + index * 10 * MINUTE_MS).map(
    (ms) => ({ ms, x: ((ms - fromMs) / MINUTE_MS) * pitch }),
  );
  return (
    <svg
      role="img"
      aria-label={copy.ribbon(
        clock(fromMs),
        clock(fromMs + MINUTES * MINUTE_MS),
        count(summary.trains),
        count(summary.late),
        count(summary.cancelled),
      )}
      viewBox={`-1 -1 ${width + 2} ${height + 1}`}
      className={cn("block w-full overflow-visible", className)}
    >
      <line x1={0} x2={width} y1={ground + 0.5} y2={ground + 0.5} className="stroke-hairline" />
      {ticks.map(({ ms, x }) => (
        <g key={ms}>
          <line x1={x} x2={x} y1={ground} y2={ground + 3} className="stroke-hairline-strong" />
          <text
            x={Math.min(width - HALF_LABEL, Math.max(HALF_LABEL, x))}
            y={height - 1}
            textAnchor="middle"
            className={cn("num fill-ink-muted", pitch > 6 ? "text-[9px]" : "text-[12px]")}
          >
            {clock(ms)}
          </text>
        </g>
      ))}
      {dots
        .filter(({ level }) => level < levels)
        .map((dot) => (
          <circle
            key={dot.key}
            r={RADIUS}
            cx={0}
            cy={0}
            strokeWidth={0.9}
            className={cn(
              dotClass(dot),
              "transition-transform duration-(--gl-duration-glide) ease-(--gl-ease-out) motion-reduce:transition-none",
            )}
            style={{
              transform: `translate(${(dot.minute + 0.5) * pitch}px, ${ground - (dot.level + 0.5) * ROW}px)`,
            }}
          />
        ))}
    </svg>
  );
}
