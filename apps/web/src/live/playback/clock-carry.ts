import { cachedTripOfKey } from "../../hooks/use-frame-trip.ts";
import { usePlaybackStore } from "../../playback/store.ts";
import { useAppStore } from "../../state/store.ts";
import { liveKeyOf } from "../train-ids.ts";
import { playbackWindowOf } from "./active-window.ts";
import type { PlaybackState } from "./driver.ts";
import { heldTripInWindow, type PlaybackWindowRef } from "./trip-keys.ts";

/** Which frames a key of the map belongs to: the live chain, one rendered hour, or a playback still opening. */
export type SelectionClock =
  | { readonly kind: "live" }
  | { readonly kind: "opening" }
  | { readonly kind: "hour"; readonly window: PlaybackWindowRef };

export function clockOf(state: PlaybackState | null): SelectionClock {
  if (state === null) return { kind: "live" };
  const window = playbackWindowOf(state.windowStart, state.windowRevision);
  return window === null ? { kind: "opening" } : { kind: "hour", window };
}

function clockId(clock: SelectionClock): string {
  return clock.kind === "hour" ? `${clock.window.start}/${clock.window.revision}` : clock.kind;
}

export interface KeyNames {
  live(key: number): string | null;
  hour(window: PlaybackWindowRef, key: number): string | null;
}

/**
 * The selection after the clock changed: a key of the old frames turns into its trip instance, which the card of the
 * new clock turns into its key there. Keys of the live chain and of each rendered hour reuse the same numbers, so a key
 * whose trip the old clock never named ends the selection (null). Undefined leaves it as it is.
 */
export function carriedId(
  selectedId: string | null,
  from: SelectionClock,
  to: SelectionClock,
  names: KeyNames,
): string | null | undefined {
  const key = liveKeyOf(selectedId);
  if (key === null || from.kind === "opening" || clockId(from) === clockId(to)) return undefined;
  return from.kind === "live" ? names.live(key) : names.hour(from.window, key);
}

const NAMES: KeyNames = { live: cachedTripOfKey, hour: heldTripInWindow };

/** Carries the selected train across every change of clock (live, playback hours, live again); returns the stop. */
export function startClockCarry(): () => void {
  let held = clockOf(usePlaybackStore.getState().state);
  return usePlaybackStore.subscribe((store) => {
    const next = clockOf(store.state);
    const carried = carriedId(useAppStore.getState().selectedId, held, next, NAMES);
    if (clockId(next) !== clockId(held)) held = next;
    if (carried !== undefined) useAppStore.getState().carry(carried);
  });
}
