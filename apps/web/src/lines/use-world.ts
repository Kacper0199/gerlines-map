import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../state/store.ts";
import { berlinDay } from "../stats/periods.ts";
import { atMinute } from "./lines-client.ts";
import { clockPinned, followMapClock, worldClock } from "./world-clock.ts";

/** How long a view waits for the map's first data time before it asks for the server's own now. */
const MAP_CLOCK_WAIT_MS = 4000;
const MINUTE_CHECK_MS = 5000;

export interface WorldMinute {
  /** False while the map may still tell its time; nothing is asked of the API until then. */
  readonly ready: boolean;
  /** The minute the map shows, for the `at` of a read; undefined when the map has no data time. */
  readonly at: string | undefined;
}

/** The instant the map shows in epoch milliseconds, read again every `stepMs`; null while the map has no data time. */
export function useWorldNow(stepMs = 1000): number | null {
  const [now, setNow] = useState<number | null>(() => worldClock.read());
  useEffect(() => {
    followMapClock();
    setNow(worldClock.read());
    const timer = setInterval(() => setNow(worldClock.read()), stepMs);
    return () => clearInterval(timer);
  }, [stepMs]);
  return now;
}

/** The minute the map shows: live, a replay or a playback. A read made with it never mixes two clocks on one screen. */
export function useWorldMinute(): WorldMinute {
  const mapMinute = useAppStore((state) => atMinute(state.status.dataTimeMs ?? null));
  const pinnedNow = useWorldNow(clockPinned ? MINUTE_CHECK_MS : 3_600_000);
  const at = clockPinned ? atMinute(pinnedNow) : mapMinute;
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    followMapClock();
    const timer = setTimeout(() => setWaited(true), MAP_CLOCK_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  return { ready: at !== undefined || waited, at };
}

/** The Berlin calendar date of the minute a read asks for, the day its answer belongs to; undefined without a minute. */
export function berlinDayOf(at: string | undefined): string | undefined {
  return at === undefined ? undefined : berlinDay(Date.parse(at));
}

export interface HeldAt {
  readonly filter: string;
  readonly at: string | undefined;
}

/**
 * The instant a list is read at. It stays the one its filter was first read at, so the pages of one list share one
 * instant and a running clock does not start the list again, until the filter changes, the map first tells its time,
 * or the map's time has moved more than `driftMs` away (a seek, or a list of what runs now grown stale).
 */
export function holdAt(
  held: HeldAt | null,
  filter: string,
  at: string | undefined,
  driftMs: number,
): HeldAt {
  if (held === null || held.filter !== filter) return { filter, at };
  if (at === undefined || at === held.at) return held;
  if (held.at === undefined) return { filter, at };
  return Math.abs(Date.parse(at) - Date.parse(held.at)) > driftMs ? { filter, at } : held;
}

/** The minute a paged list asks with: held while `filter` stays and the map's clock stays within `driftMs` of it. */
export function useHeldAt(
  world: WorldMinute,
  filter: string,
  driftMs = Number.POSITIVE_INFINITY,
): string | undefined {
  const [held, setHeld] = useState<HeldAt | null>(null);
  const next = world.ready ? holdAt(held, filter, world.at, driftMs) : held;
  if (next !== held) setHeld(next);
  return next?.at;
}

/**
 * `value` followed at most once per `pauseMs`: at once after a rest, and with its latest state once the pause is over
 * while it keeps changing. A playback at high speed passes many minutes a second; a read keyed by the minute then
 * runs as often as the station board does.
 */
export function useThrottled<T>(value: T, pauseMs: number): T {
  const [shown, setShown] = useState(value);
  const changedAt = useRef(Number.NEGATIVE_INFINITY);
  useEffect(() => {
    if (Object.is(value, shown)) return;
    const wait = Math.max(0, pauseMs - (performance.now() - changedAt.current));
    const timer = setTimeout(() => {
      changedAt.current = performance.now();
      setShown(value);
    }, wait);
    return () => clearTimeout(timer);
  }, [value, shown, pauseMs]);
  return shown;
}
