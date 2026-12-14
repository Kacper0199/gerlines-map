// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SHOWN_WAIT_MS } from "../journeys/shown-instant.ts";
import type { PlaybackState } from "../live/playback/driver.ts";
import { usePlaybackStore } from "../playback/store.ts";
import { initialState, useAppStore } from "../state/store.ts";
import { configureApiPresent, useWorldTimeUnknown } from "../state/world-clock.ts";
import { useBoardClock } from "./use-board-clock.ts";

const MAP_AT = Date.parse("2026-11-13T16:41:20Z");
const API_AT = "2026-11-13T16:20:16.000Z";
const DEVICE_AT = Date.parse("2026-12-11T10:00:00Z");

let monotonic = 0;
let playbackWanted = false;
const asked: string[] = [];
let answer: () => Response;

const statusBody = (at: string) =>
  JSON.stringify({
    at,
    live: { confirmedAt: null, frameAgeSeconds: null, staleAfterSeconds: 30, state: "down" },
    sources: [],
  });

async function elapse(ms: number): Promise<void> {
  await act(async () => {
    monotonic += ms;
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  useAppStore.setState(initialState());
  vi.useFakeTimers();
  vi.setSystemTime(DEVICE_AT);
  monotonic = 0;
  playbackWanted = false;
  asked.length = 0;
  answer = () => new Response(statusBody(API_AT), { status: 200 });
  configureApiPresent({
    fetch: async (input) => {
      asked.push(input);
      return answer();
    },
    monotonic: () => monotonic,
    playbackWanted: () => playbackWanted,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  configureApiPresent();
  usePlaybackStore.setState({ state: null });
});

it.each([["loading"], ["error"]] as const)(
  "never takes the device's clock while the map has no instant (%s)",
  async (state) => {
    useAppStore.setState({ status: { ...initialState().status, state } });
    answer = () => new Response("{}", { status: 503 });
    const { result } = renderHook(() => useBoardClock(60_000));
    await elapse(30_000);
    expect(result.current).toBeNull();
  },
);

it("follows the map's instant in steps", () => {
  useAppStore.setState({ status: { ...initialState().status, dataTimeMs: MAP_AT } });
  const { result } = renderHook(() => useBoardClock(60_000));
  expect(result.current).toBe(Date.parse("2026-11-13T16:41:00Z"));
});

describe("the live data out from the first load", () => {
  it("waits as long as a search from the address, then takes the API's present and carries it on", async () => {
    useAppStore.setState({ status: { ...initialState().status, state: "error" } });
    const { result } = renderHook(() => useBoardClock(60_000));
    await elapse(SHOWN_WAIT_MS - 1);
    expect(asked).toEqual([]);
    expect(result.current).toBeNull();
    await elapse(1);
    expect(asked).toEqual(["/api/v1/status"]);
    expect(result.current).toBe(Date.parse("2026-11-13T16:20:00Z"));
    await elapse(60_000);
    expect(result.current).toBe(Date.parse("2026-11-13T16:21:00Z"));
    expect(asked).toHaveLength(1);
  });

  it("asks once for every panel that waits", async () => {
    const { result } = renderHook(() => [useBoardClock(60_000), useBoardClock(30_000)]);
    await elapse(SHOWN_WAIT_MS);
    expect(asked).toHaveLength(1);
    expect(result.current).toEqual([
      Date.parse("2026-11-13T16:20:00Z"),
      Date.parse("2026-11-13T16:20:00Z"),
    ]);
  });

  it("gives the map's instant back its place once it comes", async () => {
    const { result } = renderHook(() => useBoardClock(60_000));
    await elapse(SHOWN_WAIT_MS);
    act(() => useAppStore.setState({ status: { ...initialState().status, dataTimeMs: MAP_AT } }));
    expect(result.current).toBe(Date.parse("2026-11-13T16:41:00Z"));
  });

  it("says the time is not known when the API cannot name it either, and Try again asks again", async () => {
    answer = () => new Response("{}", { status: 503 });
    const { result } = renderHook(() => ({
      at: useBoardClock(60_000),
      ...useWorldTimeUnknown(),
    }));
    await elapse(SHOWN_WAIT_MS);
    expect(result.current.unknown).toBe(true);
    expect(result.current.at).toBeNull();
    answer = () => new Response(statusBody(API_AT), { status: 200 });
    await act(async () => {
      result.current.retry();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(asked).toHaveLength(2);
    expect(result.current.unknown).toBe(false);
    expect(result.current.at).toBe(Date.parse("2026-11-13T16:20:00Z"));
  });

  it("does not say unknown while the map shows an instant", async () => {
    answer = () => new Response("{}", { status: 503 });
    useAppStore.setState({ status: { ...initialState().status, dataTimeMs: MAP_AT } });
    const { result } = renderHook(() => useWorldTimeUnknown());
    await elapse(SHOWN_WAIT_MS);
    expect(asked).toEqual([]);
    expect(result.current.unknown).toBe(false);
  });
});

describe("a playback asked for while the live data is out", () => {
  const OPENING = {
    phase: "opening",
    playing: false,
    position: Date.parse("2026-11-01T09:00:00Z") / 1000,
    speed: 1,
    windowStart: null,
    windowEnd: null,
    error: null,
    notice: null,
  } as unknown as PlaybackState;

  it("never asks for the API's present while a link's moment waits to play", async () => {
    playbackWanted = true;
    const { result } = renderHook(() => useBoardClock(60_000));
    await elapse(SHOWN_WAIT_MS + 30_000);
    expect(asked).toEqual([]);
    expect(result.current).toBeNull();
    playbackWanted = false;
    await elapse(1_000);
    expect(asked).toEqual(["/api/v1/status"]);
  });

  it("shows no present of the API while a playback opens", async () => {
    const { result } = renderHook(() => ({ at: useBoardClock(60_000), ...useWorldTimeUnknown() }));
    await elapse(SHOWN_WAIT_MS);
    expect(result.current.at).not.toBeNull();
    act(() => usePlaybackStore.setState({ state: OPENING }));
    expect(result.current.at).toBeNull();
    expect(result.current.unknown).toBe(false);
  });
});

describe("the map silent again", () => {
  it("asks once more after the usual wait, once per silence", async () => {
    const { result } = renderHook(() => useBoardClock(60_000));
    await elapse(SHOWN_WAIT_MS);
    expect(asked).toHaveLength(1);
    act(() => useAppStore.setState({ status: { ...initialState().status, dataTimeMs: MAP_AT } }));
    expect(result.current).toBe(Date.parse("2026-11-13T16:41:00Z"));
    act(() =>
      useAppStore.setState({ status: { ...initialState().status, dataTimeMs: undefined } }),
    );
    expect(result.current).toBeNull();
    await elapse(SHOWN_WAIT_MS - 1);
    expect(asked).toHaveLength(1);
    await elapse(1);
    expect(asked).toHaveLength(2);
    expect(result.current).toBe(Date.parse("2026-11-13T16:20:00Z"));
    await elapse(5 * SHOWN_WAIT_MS);
    expect(asked).toHaveLength(2);
  });
});
