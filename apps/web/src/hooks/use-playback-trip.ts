import { useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "../api-fetch.ts";
import { playbackWindowOf } from "../live/playback/active-window.ts";
import {
  fetchKeyOfTrip,
  fetchTripOfKey,
  type PlaybackWindowRef,
} from "../live/playback/trip-keys.ts";
import { usePlaybackStore } from "../playback/store.ts";
import type { TripLookup } from "./use-frame-trip.ts";
import type { FetchLike } from "./use-train-detail.ts";

export interface PlaybackLookupOptions {
  readonly fetch?: FetchLike;
  /** How long a failed lookup waits before it asks once more. */
  readonly retryMs?: number;
}

const RETRY_MS = 5_000;

/** Asks, and once more after `retryMs` when the answer was a failure (not a miss). */
async function askTwice<T extends { readonly kind: string }>(
  ask: () => Promise<T>,
  retryMs: number,
  signal: AbortSignal,
): Promise<T> {
  const first = await ask();
  if (first.kind !== "error" || signal.aborted) return first;
  await new Promise((resolve) => setTimeout(resolve, retryMs));
  return signal.aborted ? first : ask();
}

export type KeyLookup =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly key: number }
  /** The hour does not draw the train. */
  | { readonly status: "missing" }
  /** The hour was rendered without its keys, or could not be asked: whether it draws the train is not known. */
  | { readonly status: "unknown" };

const defaultFetch: FetchLike = (input, init) => apiFetch(input, init);

/** The hour the playback plays, with the revision its frames come from; null before its first index. */
export function usePlaybackWindow(): PlaybackWindowRef | null {
  const start = usePlaybackStore((store) => store.state?.windowStart ?? null);
  const revision = usePlaybackStore((store) => store.state?.windowRevision ?? null);
  return useMemo(() => playbackWindowOf(start, revision), [start, revision]);
}

const windowIdOf = (window: PlaybackWindowRef | null) =>
  window === null ? null : `${window.start}/${window.revision}`;

interface HeldTrip {
  readonly key: number;
  readonly windowId: string;
  readonly value: TripLookup;
}

/**
 * The trip behind a frame key of the hour played, asked of that hour only: keys of neighbouring hours and of the live
 * chain reuse the same numbers. A change of clock carries the selection by its trip (`clock-carry.ts`), so a key here
 * was always picked in this hour. A failed lookup asks once more.
 */
export function usePlaybackTripOfKey(
  key: number,
  window: PlaybackWindowRef | null,
  { fetch = defaultFetch, retryMs = RETRY_MS }: PlaybackLookupOptions = {},
): TripLookup {
  const [held, setHeld] = useState<HeldTrip | null>(null);
  const windowId = windowIdOf(window);
  const fetchRef = useRef(fetch);
  useEffect(() => {
    fetchRef.current = fetch;
  });

  useEffect(() => {
    if (window === null || windowId === null) return;
    const controller = new AbortController();
    const options = { fetch: fetchRef.current, signal: controller.signal };
    const ask = () => fetchTripOfKey(window, key, options);
    void askTwice(ask, retryMs, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setHeld({
        key,
        windowId,
        value:
          result.kind === "ok"
            ? { status: "ready", tripInstanceId: result.tripInstanceId }
            : { status: "missing" },
      });
    });
    return () => controller.abort();
  }, [key, windowId, window, retryMs]);

  return held?.key === key && held.windowId === windowId ? held.value : { status: "loading" };
}

/** The frame key a trip picked from the list has in the hour played; missing when the hour does not draw it. */
export function usePlaybackKeyOfTrip(
  tripInstanceId: string,
  window: PlaybackWindowRef | null,
  { fetch = defaultFetch, retryMs = RETRY_MS }: PlaybackLookupOptions = {},
): KeyLookup {
  const [held, setHeld] = useState<{ readonly id: string; readonly value: KeyLookup } | null>(null);
  const windowId = windowIdOf(window);
  const fetchRef = useRef(fetch);
  useEffect(() => {
    fetchRef.current = fetch;
  });
  useEffect(() => {
    if (window === null) return;
    const controller = new AbortController();
    const id = `${tripInstanceId}@${windowId}`;
    const options = { fetch: fetchRef.current, signal: controller.signal };
    const ask = () => fetchKeyOfTrip(window, tripInstanceId, options);
    void askTwice(ask, retryMs, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setHeld({
        id,
        value:
          result.kind === "ok"
            ? { status: "ready", key: result.key }
            : { status: result.kind === "not-found" ? "missing" : "unknown" },
      });
    });
    return () => controller.abort();
  }, [tripInstanceId, windowId, window, retryMs]);

  if (window === null) return { status: "unknown" };
  return held?.id === `${tripInstanceId}@${windowId}` ? held.value : { status: "loading" };
}

/** Seconds the recorded card may lag behind the playback before it asks again. */
const STEP_S = 10;
/** The card asks at most this often, whatever the speed. */
const EVERY_MS = 2_000;

/**
 * The instant the card of a playback reads its train at, epoch ms: the playback's position (Unix seconds), followed in
 * steps of 10 s at most every 2 s, so a fast playback does not ask for every second it passes.
 */
export function useRecordedInstant(position: number | null): number | null {
  const [held, setHeld] = useState(position === null ? null : Math.floor(position));
  const latest = useRef(position);
  useEffect(() => {
    latest.current = position;
  });
  useEffect(() => {
    const timer = setInterval(() => {
      const now = latest.current;
      setHeld((value) =>
        now === null || (value !== null && Math.abs(now - value) < STEP_S)
          ? value
          : Math.floor(now),
      );
    }, EVERY_MS);
    return () => clearInterval(timer);
  }, []);
  if (position === null) return null;
  return (held ?? Math.floor(position)) * 1000;
}
