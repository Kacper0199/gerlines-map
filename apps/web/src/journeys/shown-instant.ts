import { useAppStore } from "../state/store.ts";

/** How long a search from the address waits for the map's first instant before it goes out without it. */
export const SHOWN_WAIT_MS = 10_000;

const mapShownAt = () => useAppStore.getState().status.dataTimeMs ?? null;

/** Settles once the map shows an instant (live, replay or playback), or after `SHOWN_WAIT_MS`. */
export function untilMapShown(): Promise<void> {
  return new Promise((resolve) => {
    if (mapShownAt() !== null) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      stop();
      resolve();
    };
    const timer = setTimeout(done, SHOWN_WAIT_MS);
    const stop = useAppStore.subscribe(() => {
      if (mapShownAt() !== null) done();
    });
  });
}
