import { useLinesCopy } from "@gerlines/i18n/lines";
import { useCopy, useFormatters, useLocale } from "@gerlines/i18n/react";
import type { AnswerSource } from "@gerlines/schema/sources";
import { Button } from "@gerlines/ui";
import { ChevronDownIcon } from "@gerlines/ui/icons";
import { useId, useState } from "react";
import { apiTrainTitle } from "../components/train/bare-name.ts";
import { DelayPill } from "../components/train/card/DelayPill.tsx";
import type { NamingLabels } from "../components/train/train-naming.ts";
import { wholeDelayMinutes } from "../modes/delay.ts";
import { MISSING_COLOUR, profileColour } from "../profile/scale.ts";
import { useAppStore } from "../state/store.ts";
import type { BandSet } from "./bands.ts";
import { bandShort, bandText } from "./format.ts";
import type { AxisStop, RunningTrain } from "./marey.ts";
import { NO_HOVER, useLinesStore } from "./store.ts";

/**
 * The name of a run of the line, never a bare number: a title of digits is the line's own number (Line 84), unless
 * it is the run's train number (Train 9580).
 */
export function runTitle(
  train: Pick<RunningTrain, "title" | "trainNumber">,
  naming: NamingLabels,
): string {
  const line = train.title === train.trainNumber ? null : train.title;
  return apiTrainTitle({ title: train.title, line }, naming);
}

function towards(stops: readonly AxisStop[], train: RunningTrain): string {
  const stop = train.direction === 0 ? stops.at(-1) : stops[0];
  return stop?.name ?? "";
}

function UnderwayRow({
  train,
  destination,
  lit,
}: {
  train: RunningTrain;
  destination: string;
  lit: boolean;
}) {
  const copy = useLinesCopy();
  const words = useCopy();
  const naming = words.train;
  const setHover = useLinesStore((state) => state.setHover);
  const select = useAppStore((state) => state.select);
  const title = runTitle(train, naming);
  const number = train.trainNumber && !title.includes(train.trainNumber) ? train.trainNumber : null;
  return (
    <li className="border-hairline border-b last:border-b-0">
      <button
        type="button"
        data-lit={lit || undefined}
        className="focus-ring press-row -mx-2 flex min-h-target w-[calc(100%+16px)] items-center gap-2.5 rounded-lg px-2 text-left hover:bg-raised data-lit:bg-raised"
        onPointerEnter={() => setHover({ section: null, run: train.id })}
        onPointerLeave={() => setHover(NO_HOVER)}
        onFocus={() => setHover({ section: null, run: train.id })}
        onBlur={() => setHover(NO_HOVER)}
        onClick={() => select(train.id)}
      >
        <span className="sr-only">
          {copy.underway.open(number ? `${title} ${number}` : title, destination)}
        </span>
        <span aria-hidden="true" className="shrink-0 font-semibold text-[15px] text-ink">
          {title}
          {number ? (
            <span className="num ml-1.5 font-normal text-[13px] text-ink-muted">{number}</span>
          ) : null}
        </span>
        <span aria-hidden="true" className="type-caption min-w-0 flex-1 truncate text-ink-muted">
          {copy.towards(destination)}
        </span>
        {train.delayS === null ? (
          <span className="type-caption shrink-0 text-ink-muted">{copy.diagram.timetable}</span>
        ) : (
          <DelayPill minutes={wholeDelayMinutes(train.delayS)} labels={words.delay} size="row" />
        )}
      </button>
    </li>
  );
}

/**
 * The runs under way at the instant the map shows, each a button that opens its train. Pointing at one or moving the
 * focus onto it lights its line in the diagram and its flag on the map.
 */
export function Underway({
  stops,
  running,
  nowMs,
  placed,
}: {
  stops: readonly AxisStop[];
  running: readonly RunningTrain[];
  nowMs: number | null;
  placed: boolean;
}) {
  const copy = useLinesCopy();
  const { clock } = useFormatters();
  const titleId = useId();
  const hovered = useLinesStore((state) => state.hover.run);
  const sorted = [...running].sort((a, b) => a.distanceM - b.distanceM);
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-1 px-4 pt-2">
      <h3 id={titleId} className="type-title m-0 flex items-baseline gap-2 text-ink">
        {copy.underway.title}
        <span className="num type-caption text-ink-muted">{running.length}</span>
      </h3>
      {running.length === 0 ? (
        <p className="type-caption m-0 py-1 text-ink-muted">
          {nowMs === null ? copy.diagram.none : copy.underway.none(clock(nowMs))}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {sorted.map((train) => (
            <UnderwayRow
              key={train.id}
              train={train}
              destination={towards(stops, train)}
              lit={train.id === hovered}
            />
          ))}
        </ul>
      )}
      {placed ? null : (
        <p className="type-caption m-0 py-1 text-ink-muted">{copy.underway.notPlaced}</p>
      )}
    </section>
  );
}

/** Every section of the shown direction with its figure in words, the text form of the bands. */
export function SectionList({ set }: { set: BandSet }) {
  const copy = useLinesCopy();
  const formatters = useFormatters();
  const locale = useLocale();
  const theme = useAppStore((state) => state.theme);
  const [open, setOpen] = useState(false);
  const listId = useId();
  const hovered = useLinesStore((state) => state.hover.section);
  const setHover = useLinesStore((state) => state.setHover);
  const format = { copy, formatters, locale };
  return (
    <section className="flex flex-col px-4">
      <Button
        variant="quiet"
        aria-expanded={open}
        aria-controls={listId}
        className="-mx-2 justify-between px-2 text-ink"
        onClick={() => setOpen(!open)}
      >
        {open ? copy.bands.hideSections : copy.bands.showSections}
        <ChevronDownIcon
          aria-hidden="true"
          className={open ? "rotate-180 transition-transform" : "transition-transform"}
        />
      </Button>
      {open ? (
        <ol id={listId} aria-label={copy.bands.sectionsLabel} className="m-0 list-none p-0 pb-2">
          {set.bands.map((band) => (
            <li
              key={band.index}
              data-lit={band.index === hovered || undefined}
              className="-mx-2 flex items-start gap-2.5 rounded-lg border-hairline border-b px-2 py-2 last:border-b-0 data-lit:bg-raised"
              onPointerEnter={() => setHover({ section: band.index, run: null })}
              onPointerLeave={() => setHover(NO_HOVER)}
            >
              <span
                aria-hidden="true"
                className="mt-1 h-3 w-1.5 shrink-0 rounded-full"
                style={
                  band.tone === null
                    ? { boxShadow: `inset 0 0 0 1px ${MISSING_COLOUR[theme]}` }
                    : { background: profileColour(band.tone, theme) }
                }
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-semibold text-[14px] text-ink">
                  {copy.to(band.from, band.to)}
                </span>
                <span className="type-caption text-ink-muted">
                  {bandText(band, set.metric, format)}
                  {band.value === null ? null : (
                    <>
                      {". "}
                      {copy.bands.runs(formatters.count(band.runs))}
                    </>
                  )}
                </span>
              </span>
              <span className="num shrink-0 pt-0.5 text-[13px] text-ink">
                {bandShort(band, set.metric, format)}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}

/** Whose data the view shows, with the licence of each source, as the answers name them. */
export function LineSources({ sources }: { sources: readonly AnswerSource[] }) {
  const copy = useLinesCopy();
  const seen = new Set<string>();
  const unique = sources.filter((source) => !seen.has(source.id) && seen.add(source.id));
  if (unique.length === 0) return null;
  return (
    <p
      data-slot="line-sources"
      className="type-caption m-0 px-4 pt-1 pb-4 text-[12px] text-ink-muted"
    >
      {copy.sources}
      {": "}
      {unique.map((source, index) => (
        <span key={source.id}>
          {index > 0 ? ", " : null}
          {source.link ? (
            <a
              href={source.link}
              target="_blank"
              rel="noreferrer"
              className="focus-ring rounded-sm underline underline-offset-2"
            >
              {source.attribution}
            </a>
          ) : (
            source.attribution
          )}
          {` (${source.licence.id})`}
        </span>
      ))}
    </p>
  );
}
