import { cachedTripOfKey } from "../../hooks/use-frame-trip.ts";
import { usePlaybackStore } from "../../playback/store.ts";
import { liveConfigOf, overrideModeOf } from "../source.ts";
import { playbackBaseOf } from "./base.ts";
import { heldTripInWindow, type PlaybackWindowRef } from "./trip-keys.ts";

/** The hour a playback plays under the page's playback base; null without its revision. */
export function playbackWindowOf(
  start: number | null,
  revision: string | null | undefined,
): PlaybackWindowRef | null {
  if (start === null || revision === null || revision === undefined) return null;
  const search = window.location.search;
  const live = liveConfigOf(search, overrideModeOf(search, import.meta.env.DEV));
  return { base: playbackBaseOf(live.baseUrl), start, revision };
}

/** Whether a playback runs, and the hour it plays (null before its first index). */
export function activePlayback(): { readonly window: PlaybackWindowRef | null } | null {
  const state = usePlaybackStore.getState().state;
  return state === null
    ? null
    : { window: playbackWindowOf(state.windowStart, state.windowRevision) };
}

/**
 * The trip a frame key stands for, as far as this page knows: a playback's keys are its hour's render's, which reuse
 * numbers of the live keys, so in a playback they are named by that hour only.
 */
export function knownTripOfFrameKey(key: number): string | null {
  const playback = activePlayback();
  if (playback === null) return cachedTripOfKey(key);
  return playback.window === null ? null : heldTripInWindow(playback.window, key);
}
