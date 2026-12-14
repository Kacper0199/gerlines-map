import { useLinesCopy } from "@gerlines/i18n/lines";
import { type PointerEvent, useEffect, useRef } from "react";
import { MISSING_COLOUR, profileColour } from "../profile/scale.ts";
import { useAppStore } from "../state/store.ts";
import type { Band, BandSet } from "./bands.ts";
import {
  type AxisScale,
  endNamePx,
  NAME_PX,
  namedStops,
  sectionNear,
  spanOnAxis,
  spanPx,
  xOf,
} from "./diagram.ts";
import { percentOf } from "./format.ts";
import type { AxisStop } from "./marey.ts";
import { NO_HOVER, useLinesStore } from "./store.ts";

const LANE = 14;
export const SKYLINE_HEIGHT = 126 + 2 * LANE;
const TOP = 6 + LANE;
const REACH = 52;
const BASE = TOP + REACH;
const AXIS = BASE + REACH + 8 + LANE;

function Axis({
  stops,
  scale,
  base,
}: {
  stops: readonly AxisStop[];
  scale: AxisScale;
  base: number;
}) {
  return (
    <>
      <line
        x1={scale.left}
        x2={scale.left + scale.width}
        y1={base + 0.5}
        y2={base + 0.5}
        stroke="var(--gl-hairline-strong)"
      />
      {stops.map((stop) => (
        <line
          key={stop.stopPlaceId}
          x1={xOf(scale, stop.x)}
          x2={xOf(scale, stop.x)}
          y1={base}
          y2={base + 5}
          stroke="var(--gl-ink-muted)"
        />
      ))}
    </>
  );
}

/** The labels of the strip's scale in the margin left of it: full up, zero, full down. */
function Ticks({ set, scale }: { set: BandSet; scale: AxisScale }) {
  const copy = useLinesCopy();
  const minutes = set.ceiling / 60;
  const full =
    set.metric === "shares"
      ? { up: copy.percent(percentOf(set.ceiling)), down: copy.percent(percentOf(set.ceiling)) }
      : { up: `+${minutes}`, down: `\u2212${minutes}` };
  const rows = [
    { y: TOP, text: full.up },
    { y: BASE, text: "0" },
    { y: BASE + REACH, text: full.down },
  ];
  return (
    <g data-slot="band-ticks">
      {rows.map((row) => (
        <g key={row.y}>
          <line
            x1={scale.left}
            x2={scale.left + scale.width}
            y1={row.y + 0.5}
            y2={row.y + 0.5}
            stroke="var(--gl-hairline)"
          />
          <text
            x={scale.left - 4}
            y={row.y + 4}
            textAnchor="end"
            className="num"
            fontSize={11}
            fill="var(--gl-ink-muted)"
          >
            {row.text}
          </text>
        </g>
      ))}
    </g>
  );
}

/** The names of the two ends of the axis in their own lanes over and under the plot, clear of the bars and the outline. */
function AxisEnds({ scale }: { scale: AxisScale }) {
  const copy = useLinesCopy();
  const [lost, made] = copy.bands.key.minutes;
  const ends = [
    { y: TOP - 7, text: lost },
    { y: BASE + REACH + LANE + 1, text: made },
  ];
  return (
    <g>
      {ends.map((end) => (
        <text
          key={end.y}
          data-slot="band-axis-end"
          x={scale.left}
          y={end.y}
          fontSize={11}
          fill="var(--gl-ink-muted)"
        >
          {end.text}
        </text>
      ))}
    </g>
  );
}

function Bar({ band, x0, x1, lit }: { band: Band; x0: number; x1: number; lit: boolean }) {
  const theme = useAppStore((state) => state.theme);
  const width = Math.max(1, x1 - x0 - 2);
  if (band.height === null || band.tone === null) {
    return (
      <line
        x1={x0 + 1}
        x2={x1 - 1}
        y1={BASE}
        y2={BASE}
        stroke={MISSING_COLOUR[theme]}
        strokeWidth={2}
        strokeDasharray="4 3"
      />
    );
  }
  const up = band.height * REACH;
  const down = (band.depth ?? 0) * REACH;
  const opacity = lit ? 1 : 0.82;
  return (
    <g data-section={band.index}>
      {up > 0 ? (
        <rect
          data-part="up"
          x={x0 + 1}
          y={BASE - up}
          width={width}
          height={up}
          fill={profileColour(band.tone, theme)}
          opacity={opacity}
        />
      ) : null}
      {down > 0 ? (
        <rect
          data-part="down"
          x={x0 + 1}
          y={BASE}
          width={width}
          height={down}
          fill={profileColour(band.downTone ?? 0, theme)}
          opacity={opacity}
        />
      ) : null}
      {up === 0 && down === 0 ? (
        <line
          x1={x0 + 1}
          x2={x0 + 1 + width}
          y1={BASE}
          y2={BASE}
          stroke={profileColour(0, theme)}
          strokeWidth={2}
        />
      ) : null}
    </g>
  );
}

function StopNames({
  stops,
  scale,
  width,
}: {
  stops: readonly AxisStop[];
  scale: AxisScale;
  width: number;
}) {
  const RIGHT_EDGE = Math.max(0, width - scale.left - scale.width);
  const named = namedStops(stops);
  const endPx = endNamePx(scale.width);
  return (
    <div aria-hidden="true" className="relative h-5 type-caption text-[11px] text-ink-muted">
      {named.map((stop) => {
        const x = xOf(scale, stop.x);
        const atLeft = x <= scale.left + 0.5;
        const atRight = x >= scale.left + scale.width - 0.5;
        return (
          <span
            key={stop.stopPlaceId}
            className="absolute top-0 truncate whitespace-nowrap"
            style={
              atRight
                ? { right: RIGHT_EDGE, maxWidth: endPx, textAlign: "right" }
                : atLeft
                  ? { left: scale.left, maxWidth: endPx }
                  : { left: x, transform: "translateX(-50%)", maxWidth: NAME_PX }
            }
          >
            {stop.name}
          </span>
        );
      })}
    </div>
  );
}

/**
 * The bands of the shown direction as bars over the axis of the line: the same walls the map stands on the track, in
 * the same left to right order. Pointing at a bar lights its wall on the map until the pointer leaves the strip, the
 * strip goes away or the touch is taken over by a scroll.
 */
export function Skyline({
  bands,
  stops,
  scale,
  width,
}: {
  bands: BandSet | null;
  stops: readonly AxisStop[];
  scale: AxisScale;
  width: number;
}) {
  const copy = useLinesCopy();
  const hovered = useLinesStore((state) => state.hover.section);
  const setHover = useLinesStore((state) => state.setHover);
  const owns = useRef(false);
  const point = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const lit = useLinesStore.getState().hover.section;
    const section = sectionNear(bands?.bands ?? [], stops, scale, event.clientX - box.left, lit);
    owns.current = true;
    setHover({ section, run: null });
  };
  const leave = () => {
    if (!owns.current) return;
    owns.current = false;
    setHover(NO_HOVER);
  };
  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  useEffect(() => () => leaveRef.current(), []);
  return (
    <div>
      <svg
        role="img"
        aria-label={copy.bands.skylineLabel}
        width={width}
        height={SKYLINE_HEIGHT}
        className="block"
        data-slot="band-strip"
        onPointerMove={point}
        onPointerLeave={leave}
        onPointerCancel={leave}
      >
        {bands ? <Ticks set={bands} scale={scale} /> : null}
        {(bands?.bands ?? []).map((band) => {
          const span = spanOnAxis(band, stops);
          if (!span) return null;
          const { x: x0, width: across } = spanPx(scale, span);
          const x1 = x0 + across;
          const lit = band.index === hovered;
          return (
            <g key={band.index}>
              <Bar band={band} x0={x0} x1={x1} lit={lit} />
              {lit ? (
                <rect
                  data-slot="band-lit"
                  x={x0 + 0.75}
                  y={TOP - 3}
                  width={Math.max(1, x1 - x0 - 1.5)}
                  height={REACH * 2 + 6}
                  rx={3}
                  fill="none"
                  stroke="var(--gl-ink)"
                  strokeWidth={1.5}
                />
              ) : null}
            </g>
          );
        })}
        {bands ? <AxisEnds scale={scale} /> : null}
        <Axis stops={stops} scale={scale} base={AXIS} />
      </svg>
      <StopNames stops={stops} scale={scale} width={width} />
    </div>
  );
}
