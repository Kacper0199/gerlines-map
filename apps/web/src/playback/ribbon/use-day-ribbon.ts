import { DAY_RIBBON_PATH, type DayRibbon } from "@gerlines/schema/day-ribbon";
import { useEffect, useState } from "react";
import { useShownTime } from "../../layers/shown-time.ts";
import { type TimedAnswer, useTimedAnswer } from "../../layers/use-timed-answer.ts";
import { usePlaybackStore } from "../store.ts";

const STEP_MS = 900_000;

export function dayRibbonUrl(date: string, atMs: number): string {
  const query = new URLSearchParams({ date, at: new Date(atMs).toISOString() });
  return `${DAY_RIBBON_PATH}?${query}`;
}

/**
 * The instant up to which the day is known, in quarter hours: the live clock of the map, kept while a playback runs,
 * or the playback's own position when that is later. Opened straight into a playback, the end of the newest rendered
 * hour stands in for the live clock the page has not seen.
 */
function useKnownUntil(): number | null {
  const shown = useShownTime(STEP_MS);
  const playing = usePlaybackStore((store) => store.state !== null);
  const newest = usePlaybackStore((store) => store.list?.windows.at(-1)?.end ?? null);
  const [live, setLive] = useState<number | null>(null);
  useEffect(() => {
    if (!playing && shown !== null) setLive(shown);
  }, [playing, shown]);
  if (!playing) return shown;
  const reached = live ?? (newest === null ? null : newest * 1000);
  return reached === null ? shown : Math.max(reached, shown ?? 0);
}

/** The ribbon of a day; an answer of another day is never shown for it. */
export function useDayRibbon(date: string): TimedAnswer<DayRibbon> {
  const until = useKnownUntil();
  const held = useTimedAnswer<DayRibbon>(until === null ? null : dayRibbonUrl(date, until), [
    "date",
    "quarters",
    "marks",
  ]);
  return held.answer !== null && held.answer.date !== date
    ? { phase: "loading", answer: null }
    : held;
}
