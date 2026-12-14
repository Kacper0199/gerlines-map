import { useAppStore } from "../state/store.ts";
import { useWorldTime } from "../state/world-clock.ts";
import { berlinDay } from "./periods.ts";

const MINUTE_MS = 60_000;

/**
 * The Berlin service day the map shows (live, replay or playback), or the API's while the live data is out from the
 * first load; the visitor's own day until either is there, which only the period pickers take as a default or a bound.
 * The figures wait for the time instead.
 */
export function useShownDay(): string {
  return berlinDay(useWorldTime(MINUTE_MS) ?? Date.now());
}

export function shownDayNow(): string {
  return berlinDay(useAppStore.getState().status.dataTimeMs ?? Date.now());
}
