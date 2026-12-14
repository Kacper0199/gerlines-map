import { useEffect, useRef } from "react";
import { useAppStore } from "../state/store.ts";
import { usePlannerStore } from "./planner-store.ts";

export const RENEW_MS = 60_000;

/** Renews the shown journeys as the map's minute moves, at most once in 60 seconds of real time, also in fast playback. */
export function useJourneyRenewal(shown: boolean): void {
  const minute = useAppStore(({ status }) =>
    status.dataTimeMs == null ? null : Math.floor(status.dataTimeMs / 60_000),
  );
  const searches = usePlannerStore((state) => state.searched);
  const last = useRef(0);
  const seen = useRef(minute);
  useEffect(() => {
    last.current = performance.now();
    seen.current = minute;
  }, [searches]);
  useEffect(() => {
    if (!shown || minute === null || minute === seen.current) return;
    const timer = setTimeout(
      () => {
        last.current = performance.now();
        seen.current = minute;
        void usePlannerStore.getState().renew();
      },
      Math.max(0, last.current + RENEW_MS - performance.now()),
    );
    return () => clearTimeout(timer);
  }, [shown, minute]);
}
