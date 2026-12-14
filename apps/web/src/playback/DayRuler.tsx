import { cn } from "@gerlines/ui";
import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
import {
  dayFraction,
  dayTicks,
  instantAtFraction,
  type RenderedDay,
  snapToRendered,
  spansOf,
} from "./days.ts";
import { rulerKeyTarget } from "./ribbon/model.ts";

const LABEL_EVERY_HOURS = 3;
const KEY_STEP_SECONDS = 60;
const SEEK_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
  "Home",
  "End",
]);

const percent = (fraction: number) => `${(fraction * 100).toFixed(3)}%`;

function Bubble({
  at,
  text,
  strong,
  below,
}: {
  at: number;
  text: string;
  strong: boolean;
  /** Over the hour labels instead of above the track, where the marks of the day stand. */
  below: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      data-slot="day-ruler-bubble"
      className={cn(
        "num pointer-events-none absolute z-10 -translate-x-1/2 whitespace-nowrap rounded-pill px-2 py-0.5 font-semibold text-[11px] leading-4 shadow-(--gl-shadow-thumb)",
        below ? "top-full mt-0.5" : "bottom-full mb-2",
        strong ? "bg-ink text-on-ink" : "bg-raised text-ink",
      )}
      style={{ left: `clamp(24px, ${percent(at)}, calc(100% - 24px))` }}
    >
      {text}
    </span>
  );
}

/**
 * Where the thumb stands before a pick: on the instant the map shows, down to the whole minute, also in the hours that
 * are not ready yet, so the live time is where the thumb is; an instant outside the day moves onto the nearest
 * playable second, and without one the thumb stands on the last playable second.
 */
export function standingOf(day: RenderedDay, idle: number | undefined): number {
  const lastSecond = (spansOf(day).at(-1)?.to ?? day.start + 1) - 1;
  const inDay = idle !== undefined && idle >= day.start && idle < day.end;
  const standing = inDay ? idle : (snapToRendered(day, idle ?? lastSecond) ?? day.start);
  return day.start + Math.floor((standing - day.start) / KEY_STEP_SECONDS) * KEY_STEP_SECONDS;
}

/** The bubble over the ruler: the dragged or pointed time, else the playhead when nothing above says the time. */
function bubbleOf({
  drag,
  pointed,
  position,
  described,
}: {
  drag: number | null;
  pointed: number | null;
  position: number | null;
  described: boolean;
}): { at: number; strong: boolean; below: boolean; picking: boolean } | null {
  const at = drag ?? pointed;
  if (at !== null) return { at, strong: drag !== null, below: described, picking: true };
  if (position !== null && !described) {
    return { at: position, strong: true, below: false, picking: false };
  }
  return null;
}

/** The track: the day faint, the playable hours stronger, filled in ink up to the thumb. */
function TrackFill({ day, value }: { day: RenderedDay; value: number }) {
  return (
    <div
      aria-hidden="true"
      className="absolute inset-x-0 top-2.5 h-1 origin-center transition-[scale] duration-(--gl-duration-hover) group-hover/ruler:scale-y-150 group-data-dragging/ruler:scale-y-150 motion-reduce:transition-none"
    >
      <div className="absolute inset-0 rounded-pill bg-ink/8" />
      {spansOf(day).map((span) => {
        const from = dayFraction(day, span.from);
        const to = dayFraction(day, span.to);
        const filled = Math.min(Math.max(dayFraction(day, value), from), to);
        return (
          <div
            key={span.from}
            data-slot="day-ruler-span"
            className="absolute inset-y-0 overflow-hidden rounded-pill bg-ink/35"
            style={{ left: percent(from), width: percent(to - from) }}
          >
            <div
              data-slot="day-ruler-fill"
              className="h-full bg-ink forced-colors:bg-[Highlight]"
              style={{ width: to > from ? percent((filled - from) / (to - from)) : "0%" }}
            />
          </div>
        );
      })}
    </div>
  );
}

function HourTicks({ day }: { day: RenderedDay }) {
  return (
    <div aria-hidden="true" className="relative h-5">
      {dayTicks(day).map((tick) => {
        const labelled = tick.hour % LABEL_EVERY_HOURS === 0;
        return (
          <span
            key={tick.at}
            className="absolute top-0 flex -translate-x-1/2 flex-col items-center gap-0.5"
            style={{ left: percent(dayFraction(day, tick.at)) }}
          >
            <span className={cn("w-px bg-ink/30", labelled ? "h-1.5" : "h-1")} />
            {labelled ? (
              <span className="num text-[11px] text-ink-muted leading-3">
                {String(tick.hour).padStart(2, "0")}
              </span>
            ) : null}
          </span>
        );
      })}
    </div>
  );
}

/**
 * The ruler of one day: the hours that can be played as a faint track filled in ink up to the thumb, the others as a
 * fainter one, a tick per hour with a label every three. The thumb stands on the playhead, or before a pick on the
 * instant the map shows moved onto the nearest playable second. A press or a drag picks a time, moved to the nearest
 * playable second; the arrows move a minute (five with Shift), Page Up and Page Down an hour, Home and End go to the
 * first and the last playable second, and the time is picked when the key is let go. The slider spans the whole track,
 * so a screen reader finds it where the thumb is drawn. `describe`, when given, says what is known of the time for
 * screen readers; the ribbon above then says the time, so the playhead has no bubble of its own.
 */
export function DayRuler({
  day,
  position,
  label,
  clock,
  gapLabel,
  describe,
  idle,
  hover,
  onHover,
  onPick,
}: {
  day: RenderedDay;
  /** The instant of the playhead in Unix seconds; null while nothing plays. */
  position: number | null;
  /** The instant the map shows while nothing plays, in Unix seconds: the ruler's value stands on it until a pick. */
  idle?: number;
  label: string;
  /** Formats an instant for the bubble and for screen readers. */
  clock: (seconds: number) => string;
  /** Names an hour that was not rendered, for the bubble over it. */
  gapLabel: string;
  describe?: (seconds: number) => string | null;
  /** The instant under a mouse pointer anywhere over the day, shared with the ribbon above. */
  hover?: number | null;
  onHover?: (instant: number | null) => void;
  /** `picked` is true for a press or a drag (a step in the browser history), false for keys (merged). */
  onPick: (instant: number, picked: boolean) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [ownHover, setOwnHover] = useState<number | null>(null);
  const pointed = hover === undefined ? ownHover : hover;
  const setPointed = onHover ?? setOwnHover;
  const value = drag ?? position ?? standingOf(day, idle);

  const instantAt = (clientX: number): number => {
    const box = track.current?.getBoundingClientRect();
    if (!box || box.width <= 0) return value;
    return instantAtFraction(day, (clientX - box.left) / box.width);
  };
  const commit = (instant: number, picked: boolean) => {
    const target = snapToRendered(day, instant);
    setDrag(null);
    if (target !== null) onPick(target, picked);
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    slider.current?.focus({ preventScroll: true });
    setDrag(instantAt(event.clientX));
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const instant = instantAt(event.clientX);
    if (drag !== null) setDrag(instant);
    else if (event.pointerType === "mouse") setPointed(instant);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const target = rulerKeyTarget(day, drag ?? value, event.key, event.shiftKey);
    if (target === null) return;
    event.preventDefault();
    const stuck = drag === null && target === value && snapToRendered(day, value) !== value;
    if (!stuck) setDrag(target);
  };
  const dragging = drag !== null;
  const bubble = bubbleOf({ drag, pointed, position, described: describe !== undefined });
  const bubbleText = (at: number) => (snapToRendered(day, at) === at ? clock(at) : gapLabel);

  return (
    <div
      data-slot="day-ruler"
      className={cn("relative flex flex-col gap-1 px-2 pb-0.5", describe ? "pt-0" : "pt-7")}
    >
      <div
        ref={track}
        data-slot="day-ruler-track"
        data-dragging={dragging || undefined}
        className="group/ruler relative h-6 cursor-pointer touch-none select-none rounded-pill has-focus-visible:outline-2 has-focus-visible:outline-(--gl-focus) has-focus-visible:outline-offset-4 has-focus-visible:outline-solid"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(event) => {
          if (drag !== null) commit(instantAt(event.clientX), true);
        }}
        onPointerCancel={() => setDrag(null)}
        onPointerLeave={() => setPointed(null)}
      >
        <TrackFill day={day} value={value} />
        {pointed !== null && !dragging ? (
          <span
            aria-hidden="true"
            data-slot="day-ruler-pointer"
            className="pointer-events-none absolute top-1 h-4 w-0.5 -translate-x-1/2 rounded-pill bg-ink/40"
            style={{ left: percent(dayFraction(day, pointed)) }}
          />
        ) : null}
        <span
          aria-hidden="true"
          data-slot="day-ruler-playhead"
          className={cn(
            "pointer-events-none absolute top-1 size-4 -translate-x-1/2 rounded-full bg-ink shadow-[0_0_0_2px_var(--gl-glass),var(--gl-shadow-thumb)] forced-colors:bg-[Highlight]",
            "transition-[scale] duration-(--gl-duration-hover) group-hover/ruler:scale-115 motion-reduce:transition-none",
            dragging && "scale-125 group-hover/ruler:scale-125",
          )}
          style={{ left: percent(dayFraction(day, value)) }}
        />
        {bubble === null ? null : (
          <Bubble
            at={dayFraction(day, bubble.at)}
            text={bubble.picking ? bubbleText(bubble.at) : clock(bubble.at)}
            strong={bubble.strong}
            below={bubble.below}
          />
        )}
        <input
          ref={slider}
          type="range"
          aria-label={label}
          aria-valuetext={describe?.(value) ?? clock(value)}
          min={day.start}
          max={day.end - 1}
          step={KEY_STEP_SECONDS}
          value={value}
          data-slot="day-ruler-slider"
          className="pointer-events-none absolute inset-0 m-0 size-full appearance-none opacity-0"
          onChange={(event) => setDrag(Number(event.target.value))}
          onKeyDown={onKeyDown}
          onKeyUp={(event) => {
            if (SEEK_KEYS.has(event.key) && drag !== null) commit(drag, false);
          }}
          onBlur={() => {
            if (drag !== null) commit(drag, false);
          }}
        />
      </div>
      <HourTicks day={day} />
    </div>
  );
}
