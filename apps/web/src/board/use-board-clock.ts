import { useWorldTime } from "../state/world-clock.ts";

/**
 * The instant the station panel shows, in steps of `stepMs`: the map's own clock (live, replay or playback), so the
 * board never stands beside trains of another time. While the live data is out from the first load, the API's present
 * after the usual wait; never the device's time, which in a replay or a playback is another day.
 */
export function useBoardClock(stepMs: number): number | null {
  return useWorldTime(stepMs);
}
