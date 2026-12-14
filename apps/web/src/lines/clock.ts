/** A step of the map's data time larger than this is a jump of the reader (a seek), not the clock running. */
const SEEK_MS = 5 * 60_000;
/** The clock runs at most this long past the last data time it was told, at the pace it runs at. */
const MAX_AHEAD_MS = 30_000;
const MAX_RATE = 120;

export interface WorldClock {
  /**
   * Tells the clock the data time the map shows now (undefined while the map has none) and, for a playback, the
   * pace it runs at: its speed while it plays, 0 while it is paused, loads or seeks. Without a pace (live, a
   * replay) the clock takes it from the last two data times.
   */
  observe(dataTimeMs: number | undefined, pace?: number): void;
  /** The instant the map shows, running on between two data times and never backwards; null without data. */
  read(): number | null;
}

/**
 * The world's clock for views that move between two frames of the map: live, a replay or a playback at any pace. It
 * follows the data time of the map and holds still rather than run back. A playback names its own pace, so a paused
 * one stands still however fast it ran before.
 */
export function createWorldClock(now: () => number = () => performance.now()): WorldClock {
  let data: number | null = null;
  let dataSeenAt = 0;
  let anchor = 0;
  let anchoredAt = 0;
  let inferred = 1;
  let told: number | undefined;
  let shown: number | null = null;

  const rate = () => (told === undefined ? inferred : Math.max(0, Math.min(MAX_RATE, told)));
  const reading = (base: number) => {
    const pace = rate();
    const candidate = Math.min(
      anchor + (now() - anchoredAt) * pace,
      base + MAX_AHEAD_MS * Math.max(1, pace),
    );
    return shown === null ? candidate : Math.max(shown, candidate);
  };

  /** A new data time: the pace is taken from the step unless it is a jump of the reader, which is followed at once. */
  const step = (dataTimeMs: number, at: number) => {
    const moved = data === null ? Number.NaN : dataTimeMs - data;
    const waited = at - dataSeenAt;
    if (moved > 0 && moved < SEEK_MS && waited > 0) inferred = Math.min(MAX_RATE, moved / waited);
    else {
      inferred = 1;
      shown = null;
    }
    data = dataTimeMs;
    dataSeenAt = at;
    anchor = dataTimeMs;
  };

  return {
    observe(dataTimeMs, pace) {
      if (dataTimeMs === undefined) {
        data = null;
        shown = null;
        told = pace;
        return;
      }
      if (dataTimeMs === data && pace === told) return;
      const at = now();
      if (dataTimeMs === data) {
        anchor = reading(data);
        shown = anchor;
      } else step(dataTimeMs, at);
      anchoredAt = at;
      told = pace;
    },
    read() {
      if (data === null) return null;
      shown = reading(data);
      return shown;
    },
  };
}

/** The pace of a playback for the clock: its speed while it plays, 0 otherwise; undefined when the live source runs. */
export function playbackPace(
  playback: { readonly phase: string; readonly speed: number } | null,
): number | undefined {
  if (playback === null) return undefined;
  return playback.phase === "playing" ? playback.speed : 0;
}
