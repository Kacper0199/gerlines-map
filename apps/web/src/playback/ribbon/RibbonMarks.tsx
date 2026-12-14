import { usePlaybackCopy } from "@gerlines/i18n/playback";
import { useFormatters, useLocale } from "@gerlines/i18n/react";
import type { RibbonMark } from "@gerlines/schema/day-ribbon";
import { IconButton, Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@gerlines/ui";
import { AlertIcon, ChevronUpIcon } from "@gerlines/ui/icons";
import { memo, useEffect, useRef, useState } from "react";
import { WARNING_COLOURS } from "../../map/signals/layer-colours.ts";
import { useAppStore } from "../../state/store.ts";
import { percentTick } from "../../stats/format.ts";
import type { RenderedDay } from "../days.ts";
import { groupMarks, lateShare } from "./model.ts";

const DEFAULT_WIDTH = 800;
const MARK =
  "relative size-6 min-h-6 min-w-6 rounded-pill p-0 text-ink before:absolute before:-inset-1 before:content-[''] hover:bg-ink/12 active:not-disabled:scale-90 aria-expanded:bg-ink/12 motion-reduce:active:not-disabled:scale-100";

const secondsOf = (mark: RibbonMark) => Date.parse(mark.at) / 1000;

/** The name of a warning's event as issued: in the page's language, else in English, else in the first one. */
function eventName(mark: Extract<RibbonMark, { kind: "warning" }>, locale: string): string {
  const find = (language: string) =>
    mark.names.find((name) => name.language.toLowerCase().startsWith(language))?.name;
  return find(locale) ?? find("en") ?? mark.names[0]?.name ?? mark.eventCode;
}

function useMarkText(): (mark: RibbonMark) => string {
  const { ribbon: copy } = usePlaybackCopy();
  const { clock, count } = useFormatters();
  const locale = useLocale();
  return (mark) => {
    const time = clock(Date.parse(mark.at));
    if (mark.kind === "warning") {
      const values = { time, event: eventName(mark, locale), level: String(mark.level) };
      return mark.edge === "begins" ? copy.warningBegins(values) : copy.warningEnds(values);
    }
    const share = (quarter: typeof mark.from) => percentTick(lateShare(quarter) ?? 0, locale);
    return copy.rise({
      from: time,
      to: clock(Date.parse(mark.to)),
      before: share(mark.from),
      after: share(mark.until),
      lateBefore: count(mark.from.late),
      allBefore: count(mark.from.measured),
      lateAfter: count(mark.until.late),
      allAfter: count(mark.until.measured),
    });
  };
}

/**
 * One glyph per meaning: a filled triangle in the colour of its level for a weather warning (beginning or end, which
 * its words say), a chevron up in the major delay colour for a rise of the late share.
 */
export function MarkGlyph({ kind, level = 1 }: { kind: RibbonMark["kind"]; level?: number }) {
  const theme = useAppStore((state) => state.theme);
  if (kind === "rise") {
    return (
      <ChevronUpIcon
        aria-hidden="true"
        size={14}
        weight="bold"
        className="block shrink-0 text-(--gl-delay-major)"
      />
    );
  }
  return (
    <AlertIcon
      aria-hidden="true"
      size={14}
      weight="fill"
      className="block shrink-0"
      color={WARNING_COLOURS[theme][Math.min(Math.max(level, 1), 4) - 1]}
    />
  );
}

function Glyph({ mark }: { mark: RibbonMark }) {
  return <MarkGlyph kind={mark.kind} level={mark.kind === "warning" ? mark.level : 1} />;
}

function useWidth() {
  const ref = useRef<HTMLUListElement>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

function Group({
  marks,
  onPick,
}: {
  marks: readonly RibbonMark[];
  onPick: (instant: number) => void;
}) {
  const { ribbon: copy, readout } = usePlaybackCopy();
  const { clock, count } = useFormatters();
  const textOf = useMarkText();
  const [open, setOpen] = useState(false);
  const first = marks[0] as RibbonMark;
  const last = marks.at(-1) as RibbonMark;
  const leading = marks.find((mark) => mark.kind === "rise") ?? first;
  const from = clock(Date.parse(first.at));
  const to = clock(Date.parse(last.at));
  const name =
    from === to
      ? readout.marksAt({ count: count(marks.length), time: from })
      : copy.marksGroup({ count: count(marks.length), from, to });
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className="focus-ring press-feedback flex h-6 cursor-pointer items-center justify-center gap-0.5 rounded-pill pr-1.5 pl-1 text-ink hover:bg-ink/12 active:not-disabled:scale-90 aria-expanded:bg-ink/12 motion-reduce:active:not-disabled:scale-100"
        aria-label={name}
      >
        <Glyph mark={leading} />
        <span className="num font-semibold text-[11px] leading-none">{marks.length}</span>
      </PopoverTrigger>
      <PopoverContent side="top" className="w-80 gap-1 p-2">
        <PopoverTitle className="px-2 pt-1">{name}</PopoverTitle>
        <ul className="m-0 max-h-64 list-none overflow-y-auto p-0">
          {marks.map((mark) => (
            <li key={textOf(mark)}>
              <button
                type="button"
                className="focus-ring press-row type-caption flex min-h-target w-full cursor-pointer items-center gap-2 rounded-[10px] px-2 py-1.5 text-left text-ink hover:bg-ink/8"
                onClick={() => {
                  setOpen(false);
                  onPick(secondsOf(mark));
                }}
              >
                <Glyph mark={mark} />
                {textOf(mark)}
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** The marks of the day under the bars; a press goes to the moment, marks too close to press open their list. */
export const RibbonMarks = memo(function RibbonMarks({
  day,
  marks,
  onPick,
}: {
  day: RenderedDay;
  marks: readonly RibbonMark[];
  onPick: (instant: number) => void;
}) {
  const { ribbon: copy } = usePlaybackCopy();
  const textOf = useMarkText();
  const { ref, width } = useWidth();
  return (
    <ul
      ref={ref}
      aria-label={copy.marks}
      data-slot="ribbon-marks"
      className="relative m-0 h-6 list-none p-0"
    >
      {groupMarks(marks, day, width, 30).map(({ fraction, marks: group }) => {
        const only = group.length === 1 ? group[0] : undefined;
        return (
          <li
            key={group[0]?.at}
            className="absolute top-0 -translate-x-1/2"
            style={{ left: `clamp(12px, ${(fraction * 100).toFixed(3)}%, calc(100% - 12px))` }}
          >
            {only ? (
              <IconButton
                label={textOf(only)}
                tooltip
                className={MARK}
                onClick={() => onPick(secondsOf(only))}
              >
                <Glyph mark={only} />
              </IconButton>
            ) : (
              <Group marks={group} onPick={onPick} />
            )}
          </li>
        );
      })}
    </ul>
  );
});
