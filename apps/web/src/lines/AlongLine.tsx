import { useLinesCopy } from "@gerlines/i18n/lines";
import { useFormatters, useLocale } from "@gerlines/i18n/react";
import { Skeleton } from "@gerlines/ui";
import { type ReactNode, useId, useMemo } from "react";
import { profileColour } from "../profile/scale.ts";
import { useAppStore } from "../state/store.ts";
import { type Band, type BandSet, tallestBand } from "./bands.ts";
import { axisScale } from "./diagram.ts";
import { bandText, percentOf, signedDecimalMinutes } from "./format.ts";
import type { AxisStop } from "./marey.ts";
import { Skyline } from "./Skyline.tsx";
import { useLinesStore } from "./store.ts";
import { useSize } from "./use-size.ts";

const GUTTER = 48;
const RIGHT_PAD = 10;

function SectionReadout({ band, standsOut }: { band: Band; standsOut: boolean }) {
  const copy = useLinesCopy();
  const formatters = useFormatters();
  const locale = useLocale();
  const theme = useAppStore((state) => state.theme);
  const format = { copy, formatters, locale };
  const known = band.value !== null;
  const mean = band.meanS;
  const item = "flex items-center gap-1 whitespace-nowrap";
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <span className="min-w-0 font-semibold text-ink">{copy.to(band.from, band.to)}</span>
        {standsOut ? <span className="whitespace-nowrap">{copy.bands.standsOut}</span> : null}
        <span className="ml-auto whitespace-nowrap">
          {known ? (
            <>
              {copy.bands.readout.runs}{" "}
              <span className="num text-ink">{formatters.count(band.runs)}</span>
            </>
          ) : (
            bandText(band, "shares", format)
          )}
        </span>
      </span>
      {known ? (
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
          {band.losing !== null ? (
            <span className={item} title={copy.bands.readout.lose}>
              <span
                aria-hidden="true"
                className="size-2 rounded-[2px]"
                style={{ background: profileColour(2, theme) }}
              />
              <span className="sr-only">{copy.bands.readout.lose}</span>
              <span className="num text-ink">{copy.percent(percentOf(band.losing))}</span>
            </span>
          ) : null}
          {band.gaining !== null ? (
            <span className={item} title={copy.bands.readout.gain}>
              <span
                aria-hidden="true"
                className="size-2 rounded-[2px]"
                style={{ background: profileColour(-2, theme) }}
              />
              <span className="sr-only">{copy.bands.readout.gain}</span>
              <span className="num text-ink">{copy.percent(percentOf(band.gaining))}</span>
            </span>
          ) : null}
          {mean !== null ? (
            <span className={item}>
              {copy.bands.readout.mean}
              <span className="num text-ink">
                {copy.minutes(signedDecimalMinutes(mean, locale))}
              </span>
            </span>
          ) : null}
          {band.scheduledKmh !== null ? (
            <span className={item}>
              {copy.bands.readout.timetableSpeed}
              <span className="num text-ink">{formatters.speed(band.scheduledKmh)}</span>
            </span>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

const READOUT =
  "type-caption m-0 col-start-1 row-start-1 flex min-h-[52px] items-start gap-2 py-1 pr-2.5 text-ink-muted";

/**
 * The section pointed at, or the one that stands out while nothing is. Every section's readout lies hidden in the
 * same cell, so the cell keeps the height of the tallest and nothing below moves while the pointer runs along the bars.
 */
function Readout({ bands }: { bands: BandSet }) {
  const section = useLinesStore((state) => state.hover.section);
  const pointed =
    section === null ? null : (bands.bands.find((entry) => entry.index === section) ?? null);
  const tallest = tallestBand(bands);
  const band = pointed ?? tallest;
  return (
    <div data-slot="line-readout-cell" className="grid">
      {bands.bands.map((entry) => (
        <p key={entry.index} aria-hidden="true" className={`${READOUT} invisible`}>
          <SectionReadout band={entry} standsOut={false} />
        </p>
      ))}
      {tallest ? (
        <p aria-hidden="true" className={`${READOUT} invisible`}>
          <SectionReadout band={tallest} standsOut />
        </p>
      ) : null}
      <p data-slot="line-readout" className={READOUT}>
        {band ? <SectionReadout band={band} standsOut={pointed === null} /> : null}
      </p>
    </div>
  );
}

export interface AlongLineProps {
  readonly stops: readonly AxisStop[];
  /** Null while the line has no figures: the heading and its note stand alone. */
  readonly bands: BandSet | null;
  /** The measure control and its legend, or the note that the line has no figures. */
  readonly controls: ReactNode;
  /** The first stop is on the right, as the map shows the line. */
  readonly mirrored: boolean;
  /** The figures are still on their way: the strip keeps its room. */
  readonly loading: boolean;
}

/**
 * The bands of the shown direction along the line: what the bars stand for, the bars over the line from end to end,
 * and the section pointed at in words. The map beside it lights the same section.
 */
export function AlongLine({ stops, bands, controls, mirrored, loading }: AlongLineProps) {
  const copy = useLinesCopy();
  const titleId = useId();
  const [sizeRef, size] = useSize<HTMLDivElement>();
  const scale = useMemo(
    () => axisScale({ left: GUTTER, width: size.width - GUTTER - RIGHT_PAD }, mirrored),
    [size.width, mirrored],
  );
  return (
    <section
      aria-labelledby={titleId}
      data-slot="along-line"
      className="flex shrink-0 flex-col gap-2"
    >
      <h3 id={titleId} className="type-title m-0 px-4 text-ink">
        {copy.bands.title}
      </h3>
      {controls}
      {bands ? (
        <div className="px-4">
          <div ref={sizeRef} className="min-h-[200px]">
            {size.width > 0 ? (
              <>
                <Skyline bands={bands} stops={stops} scale={scale} width={size.width} />
                <Readout bands={bands} />
              </>
            ) : null}
          </div>
        </div>
      ) : loading ? (
        <div role="status" aria-label={copy.bands.loading} className="px-4">
          <Skeleton className="h-[196px] w-full rounded-lg" />
        </div>
      ) : null}
    </section>
  );
}
