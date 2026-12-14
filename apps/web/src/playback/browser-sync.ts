import { useAppStore } from "../state/store.ts";
import { startPlaybackUrlSync } from "./playback-sync.ts";
import { usePlaybackStore } from "./store.ts";

const mapInstant = () => {
  const ms = useAppStore.getState().status.dataTimeMs;
  return ms === undefined ? null : Math.floor(ms / 1000);
};

/** The address sync over the window and the playback store, started once the map is mounted. */
export function browserPlaybackSync(): { stop(): void } {
  const store = usePlaybackStore;
  return startPlaybackUrlSync(
    {
      location: window.location,
      history: window.history,
      addPopListener: (listener) => {
        window.addEventListener("popstate", listener);
        return () => window.removeEventListener("popstate", listener);
      },
      now: () => performance.now(),
      later: (callback, ms) => {
        const timer = setTimeout(callback, ms);
        return () => clearTimeout(timer);
      },
    },
    {
      state: () => store.getState().state,
      ready: () => store.getState().send !== null,
      subscribe: (listener) => {
        const stopPlayback = store.subscribe(listener);
        const stopInstant = useAppStore.subscribe((next, previous) => {
          if (previous.status.dataTimeMs === undefined && next.status.dataTimeMs !== undefined) {
            listener();
          }
        });
        return () => {
          stopPlayback();
          stopInstant();
        };
      },
      start: (at) => store.getState().start(at),
      seek: (at) => store.getState().seek(at),
      lastPick: () => store.getState().lastPick,
      stop: () => store.getState().stop(),
      mapInstant,
      refuse: (code) => store.getState().refuse(code),
    },
  );
}
