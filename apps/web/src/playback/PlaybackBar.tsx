import { usePlaybackCopy } from "@gerlines/i18n/playback";
import { useCopy } from "@gerlines/i18n/react";
import { Button, cn, IconButton } from "@gerlines/ui";
import {
  CloseIcon,
  LiveIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
} from "@gerlines/ui/icons";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Segmented } from "../components/shell/Segmented.tsx";
import { useAutoRetry } from "../hooks/use-auto-retry.ts";
import type { PlaybackState } from "../live/playback/driver.ts";
import { useAppStore } from "../state/store.ts";
import { DayRuler, standingOf } from "./DayRuler.tsx";
import { playedDay, type RenderedDay, renderedDays, snapToRendered, spansOf } from "./days.ts";
import { DayCalendar } from "./ribbon/DayCalendar.tsx";
import { DayRibbon, RibbonNotes, useQuarterText } from "./ribbon/DayRibbon.tsx";
import { quarterAt, stepOver } from "./ribbon/model.ts";
import { useDayRibbon } from "./ribbon/use-day-ribbon.ts";
import { usePlaybackKeys } from "./ribbon/use-playback-keys.ts";
import { SPEEDS, usePlaybackStore } from "./store.ts";
import { useClockWithSeconds } from "./use-clock.ts";

export const PLAYBACK_BAR_ID = "playback-panel";
export const STEP_SECONDS = 300;

const SPEED_OPTIONS = SPEEDS.map((speed) => ({ value: String(speed), label: `${speed}x` }));

function Messages({ state, listFailed }: { state: PlaybackState | null; listFailed: boolean }) {
  const copy = usePlaybackCopy();
  const refused = usePlaybackStore((store) => store.refused);
  const code = state?.error ?? state?.notice ?? (state === null ? refused : null);
  const problem = code !== null ? copy.errors[code] : listFailed ? copy.listError : null;
  let progress: string | null = null;
  if (code === null && state?.phase === "ended") progress = copy.ended;
  else if (code === null && (state?.phase === "seeking" || state?.phase === "opening")) {
    progress = copy.seeking;
  }
  return (
    <>
      <div role="status" aria-live="polite">
        {progress === null ? null : (
          <p className="type-caption m-0 px-2 text-ink-muted">{progress}</p>
        )}
      </div>
      <div role="alert">
        {problem === null ? null : (
          <p className="type-caption m-0 flex items-start gap-2 px-2 text-ink">
            <span
              aria-hidden="true"
              className="mt-1 size-2 shrink-0 rounded-full shadow-[inset_0_0_0_2px_var(--gl-error)]"
            />
            {problem}
          </p>
        )}
      </div>
    </>
  );
}

function Transport({ state }: { state: PlaybackState }) {
  const copy = usePlaybackCopy();
  const { playback } = useCopy();
  const clock = useClockWithSeconds();
  const play = usePlaybackStore((store) => store.play);
  const pause = usePlaybackStore((store) => store.pause);
  const shownPlaying = state.playing && state.phase !== "ended";
  return (
    <>
      <IconButton
        label={shownPlaying ? copy.pause : copy.play}
        variant="solid"
        data-slot="play-pause"
        disabled={state.phase === "ended" || state.error !== null}
        onClick={shownPlaying ? pause : play}
        className="size-11"
      >
        {shownPlaying ? (
          <PauseIcon size={20} weight="fill" />
        ) : (
          <PlayIcon size={20} weight="fill" />
        )}
      </IconButton>
      <div className="flex min-w-[5.5rem] flex-col pl-1" role="timer" aria-label={copy.time}>
        <span
          className="num font-semibold text-[22px] text-ink leading-6"
          data-slot="playback-clock"
        >
          {clock(state.position)}
        </span>
        <span className="text-[12px] text-ink-muted leading-4">{playback.label}</span>
      </div>
    </>
  );
}

function Steps({ day, position }: { day: RenderedDay; position: number }) {
  const copy = usePlaybackCopy();
  const seek = usePlaybackStore((store) => store.seek);
  const step = (by: number) => {
    const target = stepOver(day, position, by);
    if (target !== null && target !== position) seek(target);
  };
  return (
    <div className="flex items-center">
      <IconButton
        label={copy.stepBack}
        variant="secondary"
        data-slot="step-back"
        onClick={() => step(-STEP_SECONDS)}
      >
        <SkipBackIcon size={20} />
      </IconButton>
      <IconButton
        label={copy.stepForward}
        variant="secondary"
        data-slot="step-forward"
        onClick={() => step(STEP_SECONDS)}
      >
        <SkipForwardIcon size={20} />
      </IconButton>
    </div>
  );
}

/** The History quick entry sits far from the dock it grows, so the dock heading takes the focus from it and gives it back. */
const HISTORY_ENTRY = "[data-slot=history-entry]";

function Frame({ children }: { children: ReactNode }) {
  const copy = usePlaybackCopy();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    const lost = active === null || active === document.body;
    const entry = active instanceof HTMLElement ? active.closest<HTMLElement>(HISTORY_ENTRY) : null;
    if (!(lost || entry !== null) || !usePlaybackStore.getState().panelOpen) return;
    heading.current?.focus({ preventScroll: true });
    if (entry === null) return;
    return () => {
      const now = document.activeElement;
      if ((now === null || now === document.body) && entry.isConnected) {
        entry.focus({ preventScroll: true });
      }
    };
  }, []);
  return (
    <section
      id={PLAYBACK_BAR_ID}
      aria-label={copy.title}
      data-slot="playback-panel"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || !leavesOnEscape(event.target)) {
          return;
        }
        event.preventDefault();
        leave();
      }}
      className="@container flex w-full flex-col gap-1"
    >
      <h2 ref={heading} tabIndex={-1} className="sr-only">
        {copy.title}
      </h2>
      {children}
    </section>
  );
}

/** The dock's own way out, the ruler and the bar itself leave on Escape; a step, a speed, a mark or the day keep the time. */
const LEAVES_ON_ESCAPE =
  "[data-slot=playback-close], [data-slot=back-to-live], [data-slot=day-ruler-slider], [data-slot=playback-panel] > h2";

function leavesOnEscape(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  return target.matches("[data-slot=playback-panel]") || target.closest(LEAVES_ON_ESCAPE) !== null;
}

function leave(): void {
  const playback = usePlaybackStore.getState();
  if (playback.state !== null) playback.stop();
  playback.closePanel();
}

function CloseBar({ className }: { className?: string }) {
  const copy = usePlaybackCopy();
  return (
    <IconButton label={copy.close} data-slot="playback-close" onClick={leave} className={className}>
      <CloseIcon size={20} />
    </IconButton>
  );
}

/** A state without the ruler (loading, no hour ready, the list failed): its words and the way out. */
function Plain({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2 pl-2">
      {children}
      <CloseBar className="ml-auto" />
    </div>
  );
}

/** The ribbon of the day over its ruler, on one time scale; a pointer over either shows its time on both. */
function RuledDay({
  day,
  position,
  onPick,
  slim,
  newest,
}: {
  day: RenderedDay;
  position: number | null;
  onPick: (instant: number, picked: boolean) => void;
  slim: boolean;
  /** The newest rendered day, the only one with hours still to come. */
  newest: boolean;
}) {
  const copy = usePlaybackCopy();
  const clock = useClockWithSeconds();
  const held = useDayRibbon(day.key);
  const textOf = useQuarterText();
  const shownMs = useAppStore((state) => state.status.dataTimeMs);
  const [hover, setHover] = useState<number | null>(null);
  usePlaybackKeys(day);
  const latestPick = useRef(onPick);
  latestPick.current = onPick;
  const pickPlayable = useCallback(
    (instant: number) => {
      const target = snapToRendered(day, instant);
      if (target !== null) latestPick.current(target, true);
    },
    [day],
  );
  const idle = shownMs === undefined ? undefined : Math.floor(shownMs / 1000);
  const standing = position === null ? standingOf(day, idle) : null;
  const lastReady = (spansOf(day).at(-1)?.to ?? day.start) * 1000;
  const waiting =
    newest && lastReady < day.end * 1000
      ? copy.history.waitingFor(clock(lastReady / 1000).slice(0, 5))
      : null;
  return (
    <>
      {slim ? null : (
        <DayRibbon
          day={day}
          held={held}
          position={position ?? standing}
          hover={hover}
          onHover={setHover}
          onPick={pickPlayable}
        />
      )}
      <DayRuler
        day={day}
        position={position}
        hover={hover}
        onHover={setHover}
        label={copy.ruler}
        clock={(seconds) => clock(seconds).slice(0, 5)}
        gapLabel={copy.gap}
        {...(shownMs === undefined ? {} : { idle: Math.floor(shownMs / 1000) })}
        describe={(seconds) => {
          const shown = held.answer === null ? null : quarterAt(held.answer, seconds);
          return held.answer === null || shown === null
            ? null
            : `${clock(seconds).slice(0, 5)}. ${textOf(held.answer, shown)}`;
        }}
        onPick={onPick}
      />
      {slim ? null : (
        <RibbonNotes
          held={held}
          hint={position === null ? copy.rulerHint : null}
          waiting={waiting}
        />
      )}
    </>
  );
}

function Loaded({
  days,
  live,
  slim,
}: {
  days: readonly RenderedDay[];
  live: ReactNode;
  slim: boolean;
}) {
  const copy = usePlaybackCopy();
  const { playback, live: states } = useCopy();
  const state = usePlaybackStore((store) => store.state);
  const start = usePlaybackStore((store) => store.start);
  const seek = usePlaybackStore((store) => store.seek);
  const setSpeed = usePlaybackStore((store) => store.setSpeed);
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const playing = state !== null && !(state.windowStart === null && state.error !== null);
  const played = playing ? playedDay(days, state) : undefined;
  const day = played ?? days.find((entry) => entry.key === pickedKey) ?? days[0];
  if (day === undefined) {
    return (
      <Plain>
        <p className="type-body m-0 text-ink-muted">{copy.empty}</p>
      </Plain>
    );
  }
  const pick = (instant: number, picked: boolean) => {
    if (playing) seek(instant, picked);
    else start(instant);
  };
  const changeDay = (next: RenderedDay) => {
    setPickedKey(next.key);
    if (!playing) return;
    const sameTime = next.start + (state.position - day.start);
    const target = snapToRendered(next, sameTime);
    if (target !== null) seek(target, true);
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        {playing ? (
          <>
            <Transport state={state} />
            <Steps day={day} position={state.position} />
          </>
        ) : (
          live
        )}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-x-2 gap-y-1.5 @max-[560px]:contents">
          {playing && !slim ? (
            <Segmented
              onGlass
              label={copy.speed}
              value={String(state.speed)}
              onValueChange={(value) => setSpeed(Number(value))}
              options={SPEED_OPTIONS}
              className="@max-[560px]:order-2 @max-[560px]:grow @max-[560px]:basis-52 [&>label]:px-2.5 @max-[560px]:[&>label]:px-1.5"
            />
          ) : null}
          {slim ? null : (
            <div
              className={cn(
                "flex min-w-0 @max-[560px]:ml-auto",
                playing ? "@max-[560px]:order-2" : "@max-[560px]:order-1",
              )}
            >
              <DayCalendar days={days} day={day} onDay={changeDay} />
            </div>
          )}
          {playing ? (
            <Button
              variant="solid"
              data-slot="back-to-live"
              onClick={leave}
              className="@max-[560px]:order-1 @max-[560px]:ml-auto @max-[560px]:px-3"
            >
              <LiveIcon size={18} />
              <span className="@max-[560px]:sr-only">{playback.backToLive}</span>
              <span aria-hidden="true" className="@min-[560px]:hidden">
                {states.live}
              </span>
            </Button>
          ) : (
            <CloseBar className="@max-[560px]:order-2" />
          )}
        </div>
      </div>
      <RuledDay
        day={day}
        position={playing ? state.position : null}
        onPick={pick}
        slim={slim}
        newest={day.key === days[0]?.key}
      />
    </>
  );
}

/**
 * The time dock grown into the playback bar: while the live source runs, the live readout with the day and the ruler
 * to pick a moment from; while a playback runs, play and pause, the clock, steps of five minutes, the speeds, the day
 * and Back to live, over the ruler with its playhead. The days come from the hours the server has rendered. Slim, it
 * keeps the head row and the ruler and leaves out the speeds, the day, the ribbon and its notes.
 */
export default function PlaybackBar({
  live,
  className,
  slim = false,
}: {
  live: ReactNode;
  className?: string;
  slim?: boolean;
}) {
  const copy = usePlaybackCopy();
  const state = usePlaybackStore((store) => store.state);
  const status = usePlaybackStore((store) => store.listStatus);
  const list = usePlaybackStore((store) => store.list);
  const loadList = usePlaybackStore((store) => store.loadList);
  const days = useMemo(() => (list ? renderedDays(list) : []), [list]);
  useEffect(() => {
    if (usePlaybackStore.getState().listStatus === "idle") void loadList();
  }, [loadList]);
  const listFailed = status === "error" && list === null;
  useAutoRetry(listFailed ? { kind: "unavailable" } : null, status === "ready", loadList);
  let body: ReactNode;
  if (listFailed) {
    body = (
      <Plain>
        <Button variant="secondary" onClick={() => void loadList()}>
          {copy.retry}
        </Button>
      </Plain>
    );
  } else if (list === null) {
    body = (
      <Plain>
        <p className="type-caption m-0 text-ink-muted">{copy.loading}</p>
      </Plain>
    );
  } else {
    body = <Loaded days={days} live={live} slim={slim} />;
  }
  return (
    <div className={cn("flex w-full flex-col", className)}>
      <Frame>
        {body}
        <Messages state={state} listFailed={listFailed} />
      </Frame>
    </div>
  );
}
