import { usePlaybackStore } from "../playback/store.ts";
import { useAppStore } from "../state/store.ts";
import { createWorldClock, playbackPace, type WorldClock } from "./clock.ts";

/** Development and probe runs only: `lineAt=<instant>` holds the lines views at that instant, running on from it. */
export const PIN_PARAM = "lineAt";

export function pinnedInstant(search: string, development: boolean): number | null {
  const params = new URLSearchParams(search);
  if (!(development || params.has("probe"))) return null;
  const at = Date.parse(params.get(PIN_PARAM) ?? "");
  return Number.isFinite(at) ? at : null;
}

function pinnedClock(at: number, now: () => number = () => performance.now()): WorldClock {
  const start = now();
  return { observe: () => undefined, read: () => at + (now() - start) };
}

const pinned =
  typeof window === "undefined" ? null : pinnedInstant(window.location.search, import.meta.env.DEV);

/** The one clock of the lines views; it follows the data time of the map from its first use on. */
export const worldClock: WorldClock = pinned === null ? createWorldClock() : pinnedClock(pinned);

/** True when a development run pinned the clock, so the views do not wait for the map's own time. */
export const clockPinned = pinned !== null;

let following = false;

export function followMapClock(): void {
  if (following || clockPinned) return;
  following = true;
  const tell = () =>
    worldClock.observe(
      useAppStore.getState().status.dataTimeMs,
      playbackPace(usePlaybackStore.getState().state),
    );
  tell();
  useAppStore.subscribe(tell);
  usePlaybackStore.subscribe(tell);
}
