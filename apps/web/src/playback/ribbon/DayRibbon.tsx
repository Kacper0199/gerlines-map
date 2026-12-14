import { useMapLayersCopy } from "@gerlines/i18n/map-layers";
import { usePlaybackCopy } from "@gerlines/i18n/playback";
import { useFormatters, useLocale } from "@gerlines/i18n/react";
import type { DayRibbon as Ribbon } from "@gerlines/schema/day-ribbon";
import { cn, InfoTip } from "@gerlines/ui";
import { memo, type PointerEvent, useMemo } from "react";
import { useShortcutsStore } from "../../a11y/shortcuts.ts";
import type { TimedAnswer } from "../../layers/use-timed-answer.ts";
import { SOURCES_PATH, withLanguage } from "../../legal/path.ts";
import { useAppStore } from "../../state/store.ts";
import { percentTick } from "../../stats/format.ts";
import { instantAtFraction, type RenderedDay } from "../days.ts";
import { lateShare, newestQuarter, peaksOf, quarterAt, type ShownQuarter } from "./model.ts";
import { MarkGlyph, RibbonMarks } from "./RibbonMarks.tsx";

const WIDE_ONLY = "@max-[560px]:sr-only";
const RUNNING = "bg-ink/45";
const LATE = "bg-(--gl-delay-major)";
const RUNNING_HEIGHT = "h-8 @max-[560px]:h-6";
const LATE_HEIGHT = "h-5 @max-[560px]:h-4";

/** A rough shape of a day of trains, for the bars that stand in while the figures load. */
const WAITING_RUNNING = Array.from({ length: 96 }, (_, index) => {
  const hour = index / 4;
  const day = Math.max(0, Math.sin(((hour - 4) / 20) * Math.PI));
  return 0.12 + 0.88 * day ** 0.6;
});
const WAITING_LATE = WAITING_RUNNING.map((value, index) => 0.25 + 0.2 * value * ((index % 7) / 7));

/** The figures of a quarter hour as a sentence; what the slider says at that time. */
export function useQuarterText(): (ribbon: Ribbon, shown: ShownQuarter) => string {
  const { ribbon: copy } = usePlaybackCopy();
  const format = useFormatters();
  const locale = useLocale();
  return (ribbon, { at, quarter }) => {
    const time = format.clock(at * 1000);
    if (quarter === null) {
      return at * 1000 > Date.parse(ribbon.at) ? copy.later(time) : copy.figuresNone(time);
    }
    const running = format.count(quarter.running);
    const share = lateShare(quarter);
    return share === null
      ? copy.figuresPlanned({ time, running })
      : copy.figures({
          time,
          running,
          share: percentTick(share, locale),
          measured: format.count(quarter.measured),
        });
  };
}

function Swatch({ colour }: { colour: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("size-2 shrink-0 rounded-[2px] forced-colors:bg-[CanvasText]", colour)}
    />
  );
}

function Figure({ colour, label, value }: { colour: string; label: string; value: string }) {
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      <Swatch colour={colour} />
      <span className="text-ink-muted">{label}</span>
      <span className="num font-semibold text-ink">{value}</span>
    </span>
  );
}

/**
 * The quarter hour under the pointer, of the playhead or the newest known one, in two numbers beside the colours of
 * their bars. It starts with its own time unless that is the minute the head of the dock shows, so its figures never
 * read as those of the head's time. The slider says the same as a sentence.
 */
function Readout({
  ribbon,
  shown,
  pointed,
}: {
  ribbon: Ribbon;
  shown: ShownQuarter | null;
  pointed: boolean;
}) {
  const { readout } = usePlaybackCopy();
  const format = useFormatters();
  const locale = useLocale();
  const quarter = shown?.quarter ?? null;
  const share = lateShare(quarter);
  const headMinute = useAppStore((state) =>
    state.status.dataTimeMs === undefined ? null : Math.floor(state.status.dataTimeMs / 60_000),
  );
  const timed = shown !== null && (pointed || Math.floor(shown.at / 60) !== headMinute);
  let figures: React.ReactNode = null;
  if (shown !== null && quarter === null) {
    figures = (
      <span className="text-ink-muted">
        {shown.at * 1000 > Date.parse(ribbon.at) ? readout.notKnown : readout.notRecorded}
      </span>
    );
  } else if (quarter !== null) {
    figures = (
      <>
        <Figure colour={RUNNING} label={readout.trains} value={format.count(quarter.running)} />
        {share === null ? (
          <span className="text-ink-muted">{readout.timetableOnly}</span>
        ) : (
          <Figure colour={LATE} label={readout.late} value={percentTick(share, locale)} />
        )}
      </>
    );
  }
  return (
    <div
      data-slot="ribbon-figures"
      className="type-caption flex min-h-5 items-center gap-x-3 whitespace-nowrap"
    >
      {shown === null || !timed ? null : (
        <span className="num w-11 shrink-0 font-semibold text-ink">
          {format.clock(shown.at * 1000)}
        </span>
      )}
      {figures}
    </div>
  );
}

const Bars = memo(function Bars({
  values,
  highest,
  active,
  className,
  colour,
}: {
  values: readonly (number | null)[];
  highest: number;
  active: number | null;
  className: string;
  colour: string;
}) {
  return (
    <div aria-hidden="true" className={cn("flex items-end gap-px", className)}>
      {values.map((value, index) => (
        <span
          key={index}
          className={cn(
            "min-w-0 flex-1 rounded-t-[1px] transition-colors duration-(--gl-duration-hover) forced-colors:bg-[CanvasText] motion-reduce:transition-none",
            index === active ? "bg-ink" : colour,
          )}
          style={{
            height:
              value === null || highest === 0
                ? 0
                : `max(${value > 0 ? 1 : 0}px, ${((value / highest) * 100).toFixed(2)}%)`,
          }}
        />
      ))}
    </div>
  );
});

/** The ribbon while its figures load or failed: the same rows, the bars as a quiet shape of a day. */
function Waiting({ failed }: { failed: boolean }) {
  const { ribbon: copy } = usePlaybackCopy();
  const shape = (values: readonly number[], className: string) => (
    <div aria-hidden="true" className={cn("flex items-end gap-px", className)}>
      {values.map((value, index) => (
        <span
          key={index}
          className="min-w-0 flex-1 rounded-t-[1px] bg-ink/10"
          style={{ height: `${(value * 100).toFixed(1)}%` }}
        />
      ))}
    </div>
  );
  return (
    <div data-slot="ribbon-waiting" className="flex flex-col gap-1 px-2">
      <div className="type-caption flex min-h-5 items-center">
        <p role="status" className={cn("m-0", failed ? "text-ink" : "sr-only")}>
          {failed ? copy.error : copy.loading}
        </p>
        {failed ? null : (
          <span
            aria-hidden="true"
            className="h-2.5 w-40 animate-pulse rounded-pill bg-ink/10 motion-reduce:animate-none"
          />
        )}
      </div>
      <div
        data-slot="ribbon-skeleton"
        className={cn(
          "flex flex-col gap-1",
          failed ? "opacity-60" : "animate-pulse motion-reduce:animate-none",
        )}
      >
        {shape(WAITING_RUNNING, RUNNING_HEIGHT)}
        {shape(WAITING_LATE, LATE_HEIGHT)}
      </div>
      <div aria-hidden="true" className="h-6" />
    </div>
  );
}

/**
 * The day over the ruler: one row of bars for the trains running at each quarter hour, one for the share of them at
 * least six minutes late, each on its own scale, and the marks of the day. The line above gives the two figures of
 * the quarter hour under the pointer, of the playhead, or the newest known one. While the day loads the rows keep
 * their place as a quiet shape of bars.
 */
export function DayRibbon({
  day,
  held,
  position,
  hover,
  onHover,
  onPick,
}: {
  day: RenderedDay;
  held: TimedAnswer<Ribbon>;
  position: number | null;
  /** The instant under a mouse pointer anywhere over the day, shared with the ruler below. */
  hover: number | null;
  onHover: (instant: number | null) => void;
  onPick: (instant: number) => void;
}) {
  const { ribbon: copy } = usePlaybackCopy();
  const ribbon = held.answer;
  if (ribbon === null) return <Waiting failed={held.phase === "error"} />;
  const instantOf = (event: PointerEvent<HTMLElement> | React.MouseEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return instantAtFraction(day, box.width > 0 ? (event.clientX - box.left) / box.width : 0);
  };
  const pointed = hover ?? position;
  const shown = pointed === null ? newestQuarter(ribbon) : quarterAt(ribbon, pointed);
  const active = shown === null ? null : Math.round((shown.at - day.start) / ribbon.stepSeconds);
  return (
    <section aria-label={copy.marks} data-slot="day-ribbon" className="flex flex-col gap-1 px-2">
      <Readout ribbon={ribbon} shown={shown} pointed={hover !== null} />
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a pointer shortcut; the slider under it does the same by keyboard */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: see above */}
      <div
        data-slot="ribbon-plot"
        className="flex cursor-pointer flex-col gap-1"
        onPointerMove={(event) => {
          if (event.pointerType === "mouse") onHover(instantOf(event));
        }}
        onPointerLeave={() => onHover(null)}
        onClick={(event) => onPick(instantOf(event))}
      >
        <Plot ribbon={ribbon} active={active} />
      </div>
      <RibbonMarks day={day} marks={ribbon.marks} onPick={onPick} />
    </section>
  );
}

/** The two rows of bars, their values worked out once per ribbon; a move of the pointer only moves the active bar. */
function Plot({ ribbon, active }: { ribbon: Ribbon; active: number | null }) {
  const rows = useMemo(
    () => ({
      running: ribbon.quarters.map((quarter) => quarter?.running ?? null),
      late: ribbon.quarters.map(lateShare),
      peaks: peaksOf(ribbon),
    }),
    [ribbon],
  );
  return (
    <>
      <Bars
        values={rows.running}
        highest={rows.peaks.running}
        active={active}
        className={RUNNING_HEIGHT}
        colour={RUNNING}
      />
      <Bars
        values={rows.late}
        highest={rows.peaks.share}
        active={active}
        className={LATE_HEIGHT}
        colour={LATE}
      />
    </>
  );
}

/** The kinds of marks the day has, each once. */
function markKinds(ribbon: Ribbon): { warnings: boolean; rises: boolean } {
  return {
    warnings: ribbon.marks.some((mark) => mark.kind === "warning"),
    rises: ribbon.marks.some((mark) => mark.kind === "rise"),
  };
}

function LegendItem({ kind, text }: { kind: "warning" | "rise"; text: string }) {
  return (
    <span className="flex items-center gap-1 whitespace-nowrap">
      <MarkGlyph kind={kind} level={2} />
      <span>{text}</span>
    </span>
  );
}

/**
 * What the marks of the day mean, each kind once, with the credit of the weather warnings beside them. Where the dock
 * is narrow the meanings move into the explanation and the credit stays.
 */
function MarksLegend({ ribbon }: { ribbon: Ribbon }) {
  const { readout } = usePlaybackCopy();
  const layers = useMapLayersCopy();
  const { warnings, rises } = markKinds(ribbon);
  if (!warnings && !rises && !ribbon.warningsRecorded) return null;
  return (
    <ul
      aria-label={readout.marksLegend}
      data-slot="ribbon-legend"
      className="m-0 flex list-none flex-wrap items-center gap-x-3 gap-y-0.5 p-0"
    >
      {warnings ? (
        <li className={WIDE_ONLY}>
          <LegendItem kind="warning" text={readout.markWarning} />
        </li>
      ) : null}
      {ribbon.warningsRecorded ? <li data-slot="ribbon-credit">{layers.sourceDwd}</li> : null}
      {rises ? (
        <li className={WIDE_ONLY}>
          <LegendItem kind="rise" text={readout.markRise} />
        </li>
      ) : null}
    </ul>
  );
}

function Notes({
  ribbon,
  hint,
  waiting,
}: {
  ribbon: Ribbon;
  hint: string | null;
  waiting: string | null;
}) {
  const { ribbon: copy } = usePlaybackCopy();
  const format = useFormatters();
  const kinds = markKinds(ribbon);
  const notes = [
    ribbon.recorded < ribbon.elapsed
      ? copy.partial({
          recorded: format.count(ribbon.recorded),
          elapsed: format.count(ribbon.elapsed),
        })
      : null,
    ribbon.warningsRecorded ? null : copy.warningsMissing,
  ].filter((note) => note !== null);
  return (
    <div
      data-slot="ribbon-notes"
      className="type-caption flex min-h-6 items-center gap-x-3 px-2 text-ink-muted"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
        {waiting === null ? null : (
          <span data-slot="ribbon-waiting-for" className="text-ink">
            {waiting}
          </span>
        )}
        {notes.length === 0 ? null : (
          <span data-slot="ribbon-partial" className="text-ink">
            {notes.join(" ")}
          </span>
        )}
        <MarksLegend ribbon={ribbon} />
      </div>
      <AboutFigures hint={hint} kinds={kinds} ribbon={ribbon} />
    </div>
  );
}

function AboutFigures({
  hint,
  kinds,
  ribbon,
}: {
  hint: string | null;
  kinds: { warnings: boolean; rises: boolean };
  ribbon: Ribbon;
}) {
  const { ribbon: copy, readout } = usePlaybackCopy();
  const format = useFormatters();
  const locale = useLocale();
  const shortcuts = useShortcutsStore((store) => store.enabled);
  const peaks = peaksOf(ribbon);
  return (
    <InfoTip label={readout.about} side="top" align="end" className="ml-auto">
      <span
        className="-mr-2 flex max-h-[min(50vh,320px)] flex-col gap-1.5 overflow-y-auto pr-2"
        data-slot="ribbon-about"
      >
        {hint === null ? null : <span className="text-ink">{hint}</span>}
        {kinds.warnings || kinds.rises ? (
          <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-ink">
            {kinds.warnings ? <LegendItem kind="warning" text={readout.markWarning} /> : null}
            {kinds.rises ? <LegendItem kind="rise" text={readout.markRise} /> : null}
          </span>
        ) : null}
        <span data-slot="ribbon-peaks" className="text-ink">
          {readout.peaks({
            count: format.count(peaks.running),
            share: percentTick(peaks.share, locale),
          })}
        </span>
        <span>{readout.counted}</span>
        {shortcuts ? <span>{copy.keys}</span> : null}
        <SourcesLink />
      </span>
    </InfoTip>
  );
}

function SourcesLink() {
  const { history } = usePlaybackCopy();
  return (
    <a
      href={withLanguage(SOURCES_PATH)}
      className="focus-ring self-start rounded-sm text-ink underline decoration-hairline-strong underline-offset-2"
    >
      {history.sources}
    </a>
  );
}

export function RibbonNotes({
  held,
  hint,
  waiting = null,
}: {
  held: TimedAnswer<Ribbon>;
  /** How to pick a time, said in the explanation of the figures. */
  hint: string | null;
  /** The one limit of the newest day: the hours after its last ready hour are not ready to play. */
  waiting?: string | null;
}) {
  const { ribbon: copy, readout } = usePlaybackCopy();
  const shortcuts = useShortcutsStore((store) => store.enabled);
  if (held.answer !== null) return <Notes ribbon={held.answer} hint={hint} waiting={waiting} />;
  return (
    <div data-slot="ribbon-notes" className="type-caption flex min-h-6 items-center px-2">
      {waiting === null ? null : (
        <span data-slot="ribbon-waiting-for" className="text-ink">
          {waiting}
        </span>
      )}
      <InfoTip label={readout.about} side="top" align="end" className="ml-auto">
        <span className="flex flex-col gap-1.5" data-slot="ribbon-about">
          {hint === null ? null : <span className="text-ink">{hint}</span>}
          {shortcuts ? <span>{copy.keys}</span> : null}
        </span>
      </InfoTip>
    </div>
  );
}
