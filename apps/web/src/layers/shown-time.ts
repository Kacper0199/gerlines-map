import { useAppStore } from "../state/store.ts";
import { berlinDay } from "../stats/periods.ts";

/** The start of the step of `stepMs` the map's clock is in, so a running clock asks again only once a step. */
export function steppedTime(dataTimeMs: number | undefined, stepMs: number): number | null {
  return dataTimeMs === undefined ? null : Math.floor(dataTimeMs / stepMs) * stepMs;
}

/** The instant the map shows (live, replay or playback), in steps; null until the first trains are there. */
export function useShownTime(stepMs: number): number | null {
  return useAppStore((state) => steppedTime(state.status.dataTimeMs, stepMs));
}

/**
 * An instant that names the Berlin calendar day the map's clock is in: 11:00 UTC of that date, about midday in Berlin
 * in winter and summer. The UTC day would be the day before during the first hour or two after midnight in Berlin.
 */
export function berlinDayInstant(dataTimeMs: number | undefined): number | null {
  return dataTimeMs === undefined ? null : Date.parse(`${berlinDay(dataTimeMs)}T11:00:00Z`);
}

/** The Berlin day the map shows, as one instant inside it; null until the first trains are there. */
export function useShownDay(): number | null {
  return useAppStore((state) => berlinDayInstant(state.status.dataTimeMs));
}
