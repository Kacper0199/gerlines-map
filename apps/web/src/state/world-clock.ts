import { useEffect, useState } from "react";
import { create } from "zustand";
import { apiFetch } from "../api-fetch.ts";
import { SHOWN_WAIT_MS } from "../journeys/shown-instant.ts";
import { steppedTime } from "../layers/shown-time.ts";
import { atOf } from "../playback/playback-url.ts";
import { usePlaybackStore } from "../playback/store.ts";
import type { FetchLike } from "../stats/stats-client.ts";
import { fetchStatus } from "../status/status-client.ts";
import { useAppStore } from "./store.ts";

/**
 * While the map has no instant (the live data is out since the page opened, or again after it had one), the API's present
 * stands in for it: asked once the map has been silent as long as a search from the address waits, then carried on by a
 * monotonic timer. Never while a playback is asked for or opening: its own instant is the one to show. No device clock is
 * read, so a replayed or played back world is never shown at the visitor's own time.
 */
export type ApiPresentPhase = "waiting" | "asking" | "known" | "unknown";

interface ApiPresentState {
  readonly phase: ApiPresentPhase;
  /** The API's present on arrival of its answer, and the monotonic time of that arrival. */
  readonly answer: { readonly atMs: number; readonly heldAt: number } | null;
  /** The monotonic time the map went silent, null while it shows an instant; the page start at first. */
  readonly silentSince: number | null;
}

interface ApiPresentSources {
  fetch: FetchLike;
  /** Milliseconds since the page opened, never set back. */
  monotonic(): number;
  /** A playback is running, opening, or named by the address and not started yet. */
  playbackWanted(): boolean;
}

const browserSources: ApiPresentSources = {
  fetch: (input, init) => apiFetch(input, init),
  monotonic: () => performance.now(),
  playbackWanted: () =>
    usePlaybackStore.getState().state !== null || atOf(window.location.search) !== null,
};
let sources = browserSources;

const FIRST: ApiPresentState = { phase: "waiting", answer: null, silentSince: 0 };
/** While a playback is wanted the wait looks again this often, so the API is asked only once it is not. */
const PLAYBACK_LOOK_MS = 1_000;

export const useApiPresent = create<ApiPresentState>(() => FIRST);

/** Tests give their own fetch and timer; with no argument the browser's come back and the present is forgotten. */
export function configureApiPresent(next?: Partial<ApiPresentSources>): void {
  sources = { ...browserSources, ...next };
  useApiPresent.setState(FIRST, true);
}

/** Asks the API for its present: the instant its status answer names, aged by how long caches held it. */
export async function askApiPresent(): Promise<void> {
  if (useApiPresent.getState().phase === "asking") return;
  useApiPresent.setState({ phase: "asking" });
  const result = await fetchStatus({ fetch: sources.fetch }).catch(() => null);
  const atMs = result?.kind === "ok" ? Date.parse(result.data.at) + result.ageS * 1000 : Number.NaN;
  useApiPresent.setState(
    Number.isFinite(atMs)
      ? { phase: "known", answer: { atMs, heldAt: sources.monotonic() } }
      : { phase: "unknown" },
  );
}

const retryApiPresent = () => void askApiPresent();

const mapInstant = () => useAppStore.getState().status.dataTimeMs;

/**
 * Follows the map: an instant forgets the API's present, so the next silence (a replay that starts over, live data out
 * again) waits and asks once more; a silence notes when it began.
 */
function followMap(): void {
  const { phase, silentSince } = useApiPresent.getState();
  if (mapInstant() !== undefined) {
    if (phase !== "waiting" && phase !== "asking")
      useApiPresent.setState({ ...FIRST, silentSince: null });
    else if (silentSince !== null) useApiPresent.setState({ silentSince: null });
  } else if (silentSince === null) {
    useApiPresent.setState({ silentSince: sources.monotonic() });
  }
}

/** Starts the wait for the map's instant and asks the API once it has run out without one and no playback is wanted. */
function useAskWhenMapSilent(silent: boolean): void {
  const phase = useApiPresent((state) => state.phase);
  const since = useApiPresent((state) => state.silentSince);
  useEffect(() => {
    followMap();
    return useAppStore.subscribe(followMap);
  }, []);
  useEffect(() => {
    if (!silent || phase !== "waiting" || since === null) return;
    let timer: ReturnType<typeof setTimeout>;
    const look = () => {
      if (mapInstant() !== undefined || useApiPresent.getState().phase !== "waiting") return;
      if (sources.playbackWanted()) timer = setTimeout(look, PLAYBACK_LOOK_MS);
      else void askApiPresent();
    };
    timer = setTimeout(look, Math.max(0, SHOWN_WAIT_MS - (sources.monotonic() - since)));
    return () => clearTimeout(timer);
  }, [silent, phase, since]);
}

/**
 * The API's present now, in steps of `stepMs`, renewed at each step while it stands in. Read in an effect and kept in
 * state, so a render never reads the timer.
 */
function usePresentInSteps(active: boolean, stepMs: number): number | null {
  const answer = useApiPresent((state) => state.answer);
  const [step, setStep] = useState<number | null>(null);
  useEffect(() => {
    if (!active || answer === null) {
      setStep(null);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const renew = () => {
      const now = answer.atMs + sources.monotonic() - answer.heldAt;
      setStep(steppedTime(now, stepMs));
      timer = setTimeout(renew, stepMs - (now % stepMs) + 1);
    };
    renew();
    return () => clearTimeout(timer);
  }, [active, answer, stepMs]);
  return active ? step : null;
}

/**
 * The instant a panel shows, in steps of `stepMs`: the map's own clock (live, replay or playback), or the API's present
 * when the map has had none for a while. Null while neither is known.
 */
export function useWorldTime(stepMs: number): number | null {
  const shown = useAppStore((state) => steppedTime(state.status.dataTimeMs, stepMs));
  const playback = usePlaybackStore((state) => state.state !== null);
  useAskWhenMapSilent(shown === null);
  const present = usePresentInSteps(shown === null && !playback, stepMs);
  return shown ?? present;
}

/** Whether a panel whose clock is `at` waits on a time neither the map nor the API could name. */
export function useTimeUnknownAt(at: number | null): boolean {
  return useWorldTimeUnknown().unknown && at === null;
}

/** Whether neither the map nor the API could name the time; `retry` asks the API again. */
export function useWorldTimeUnknown(): { readonly unknown: boolean; readonly retry: () => void } {
  const silent = useAppStore((state) => state.status.dataTimeMs === undefined);
  const playback = usePlaybackStore((state) => state.state !== null);
  const phase = useApiPresent((state) => state.phase);
  return { unknown: silent && !playback && phase === "unknown", retry: retryApiPresent };
}
