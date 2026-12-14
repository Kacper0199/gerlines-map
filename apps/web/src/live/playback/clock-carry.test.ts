// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearTripCache, seedTripOfKey } from "../../hooks/use-frame-trip.ts";
import { usePlaybackStore } from "../../playback/store.ts";
import { initialState, useAppStore } from "../../state/store.ts";
import { carriedId, clockOf, startClockCarry } from "./clock-carry.ts";
import type { PlaybackState } from "./driver.ts";
import { clearPlaybackKeys, fetchTripOfKey, type PlaybackWindowRef } from "./trip-keys.ts";

const TRIP = "e2d413cd-ae06-5f5c-acd3-77bf0376ccf1";
const LIVE_KEY = 27355188;
const HOUR_KEY = 27347888;
const HOUR: PlaybackWindowRef = {
  base: "/playback/v1",
  start: 1794571200,
  revision: "dd76dec1a29a",
};
const NEXT: PlaybackWindowRef = {
  base: "/playback/v1",
  start: 1794582000,
  revision: "47188574c32f",
};

function playing(window: PlaybackWindowRef | null): PlaybackState {
  return {
    phase: "playing",
    playing: true,
    position: (window?.start ?? 1794571200) + 600,
    speed: 1,
    windowStart: window?.start ?? null,
    windowEnd: window === null ? null : window.start + 3600,
    windowRevision: window?.revision ?? null,
    error: null,
    notice: null,
  };
}

async function holdHourKey(window: PlaybackWindowRef, key: number, trip: string) {
  const fetch = async () =>
    new Response(JSON.stringify({ data: { key, tripInstanceId: trip } }), { status: 200 });
  await fetchTripOfKey(window, key, { fetch });
}

let stop: () => void = () => undefined;

beforeEach(() => {
  clearTripCache();
  clearPlaybackKeys();
  usePlaybackStore.setState({ state: null });
  useAppStore.setState(initialState());
  stop = startClockCarry();
});

afterEach(() => {
  stop();
  usePlaybackStore.setState({ state: null });
});

describe("carriedId", () => {
  const names = {
    live: (key: number) => (key === LIVE_KEY ? TRIP : null),
    hour: (window: PlaybackWindowRef, key: number) =>
      window.start === HOUR.start && key === HOUR_KEY ? TRIP : null,
  };

  it("names the train by its trip on every change of clock, never by the old key number", () => {
    const live = clockOf(null);
    expect(carriedId(`live:${LIVE_KEY}`, live, { kind: "opening" }, names)).toBe(TRIP);
    expect(carriedId(`live:${HOUR_KEY}`, { kind: "hour", window: HOUR }, live, names)).toBe(TRIP);
    expect(
      carriedId(
        `live:${HOUR_KEY}`,
        { kind: "hour", window: HOUR },
        { kind: "hour", window: NEXT },
        names,
      ),
    ).toBe(TRIP);
  });

  it("ends a selection whose trip the old clock never named, and leaves trips and unchanged clocks alone", () => {
    expect(carriedId("live:5", clockOf(null), { kind: "opening" }, names)).toBeNull();
    expect(carriedId(TRIP, clockOf(null), { kind: "hour", window: HOUR }, names)).toBeUndefined();
    expect(carriedId(`live:${LIVE_KEY}`, clockOf(null), clockOf(null), names)).toBeUndefined();
    expect(
      carriedId(
        `live:${HOUR_KEY}`,
        { kind: "hour", window: HOUR },
        { kind: "hour", window: HOUR },
        names,
      ),
    ).toBeUndefined();
    expect(carriedId(null, clockOf(null), { kind: "opening" }, names)).toBeUndefined();
  });
});

describe("a train carried from live into History and back", () => {
  it("keeps the same train and its Follow through live, two hours and live again", async () => {
    seedTripOfKey(LIVE_KEY, TRIP);
    const app = useAppStore.getState();
    app.select(`live:${LIVE_KEY}`);
    app.setSelectedDrawn(true, LIVE_KEY);
    app.setFollowing(true);

    usePlaybackStore.setState({ state: playing(null) });
    expect(useAppStore.getState()).toMatchObject({ selectedId: TRIP, following: true });

    usePlaybackStore.setState({ state: playing(HOUR) });
    expect(useAppStore.getState().selectedId).toBe(TRIP);
    await holdHourKey(HOUR, HOUR_KEY, TRIP);
    useAppStore.getState().carry(`live:${HOUR_KEY}`);

    usePlaybackStore.setState({ state: playing(NEXT) });
    expect(useAppStore.getState()).toMatchObject({ selectedId: TRIP, following: true });

    await holdHourKey(NEXT, 27358881, TRIP);
    useAppStore.getState().carry("live:27358881");
    usePlaybackStore.setState({ state: null });
    expect(useAppStore.getState()).toMatchObject({ selectedId: TRIP, following: true });
  });

  it("closes a card whose key the hour never named, rather than show the train that holds that number in live", () => {
    useAppStore.getState().select(`live:${HOUR_KEY}`);
    usePlaybackStore.setState({ state: playing(HOUR) });
    usePlaybackStore.setState({ state: null });
    expect(useAppStore.getState().selectedId).toBeNull();
  });
});
