import { useEffect } from "react";
import { useShortcutsStore } from "../../a11y/shortcuts.ts";
import type { RenderedDay } from "../days.ts";
import { type PlaybackStore, usePlaybackStore } from "../store.ts";
import { type PlaybackKey, playableEnds, playbackKey, stepOver } from "./model.ts";

const DOCK = "[data-slot=time-dock]";
const TYPING = "input:not([type=range]):not([type=radio]), textarea, select, [contenteditable]";
const POPUPS = "[role=dialog], [role=menu], [role=listbox]";
const PRESSABLE = "button, a, [role=button]";
const OWN_ARROWS = "input, [role=radiogroup]";

/**
 * Whether the dock may take the key from where the focus is: never from a text field or an open popup, space not from
 * a button, the arrows and Home only from the dock itself or from no element at all, since the map and the lists use
 * them too.
 */
export function dockTakes(key: string, target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  if (target.closest(TYPING) || target.closest(POPUPS)) return false;
  if (key === " ") return !target.closest(PRESSABLE);
  if (key.length === 1) return true;
  if (target.closest(OWN_ARROWS)) return false;
  return target === document.body || target.closest(DOCK) !== null;
}

type Playback = Pick<PlaybackStore, "state" | "start" | "seek" | "play" | "pause">;

function targetOf(
  action: Exclude<PlaybackKey, { do: "toggle" }>,
  day: RenderedDay,
  from: number,
  ends: ReturnType<typeof playableEnds>,
): number | null {
  if (action.do === "step") return stepOver(day, from, action.by);
  if (ends === null) return null;
  return action.do === "start" ? ends.first : ends.last;
}

/**
 * Does what a key asks: before a playback runs, space, K and Home start the day at its first ready hour and End at its
 * last ready second. Gives back the instant asked for; `aimed`, the one of the key before, is where a step starts while
 * the map still jumps there.
 */
export function runPlaybackKey(
  action: PlaybackKey,
  day: RenderedDay,
  playback: Playback,
  aimed: number | null = null,
): number | null {
  const { state } = playback;
  const ends = playableEnds(day);
  if (state === null) {
    if (action.do === "step" || ends === null) return null;
    const begin = action.do === "end" ? ends.last : ends.first;
    playback.start(begin);
    return begin;
  }
  if (action.do === "toggle") {
    if (state.playing && state.phase !== "ended") playback.pause();
    else playback.play();
    return aimed;
  }
  const jumping = state.phase === "seeking" || state.phase === "opening";
  const from = jumping && aimed !== null ? aimed : state.position;
  const target = targetOf(action, day, from, ends);
  if (target === null) return aimed;
  playback.seek(target);
  return target;
}

/** The keys of the time dock while it is grown and the shortcuts are on. */
export function usePlaybackKeys(day: RenderedDay): void {
  const enabled = useShortcutsStore((state) => state.enabled);
  useEffect(() => {
    if (!enabled) return;
    let aimed: number | null = null;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const action = playbackKey(event.key, event.shiftKey);
      if (action === null || !dockTakes(event.key, event.target)) return;
      event.preventDefault();
      if (event.repeat && action.do !== "step") return;
      aimed = runPlaybackKey(action, day, usePlaybackStore.getState(), aimed);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled, day]);
}
