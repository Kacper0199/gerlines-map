import { useEffect, useRef } from "react";
import { useAppStore } from "./store.ts";

/**
 * Calls `onStart` each time the reader starts Follow, by its button or a key, so what lies over the map can make
 * room for the train. A Follow that starts by itself, or with a turn of the view, leaves the page as it is.
 */
export function useFollowStart(onStart: () => void): void {
  const latest = useRef(onStart);
  useEffect(() => {
    latest.current = onStart;
  });
  useEffect(
    () =>
      useAppStore.subscribe((state, before) => {
        if (state.following && !before.following && !state.followAuto) latest.current();
      }),
    [],
  );
}
