// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPlaybackKeys, type PlaybackWindowRef } from "../live/playback/trip-keys.ts";
import {
  usePlaybackKeyOfTrip,
  usePlaybackTripOfKey,
  useRecordedInstant,
} from "./use-playback-trip.ts";

const TRIP = "e2d413cd-ae06-5f5c-acd3-77bf0376ccf1";
const OTHER = "0a1b2c3d-1111-5222-8333-444455556666";
const HOUR_A: PlaybackWindowRef = {
  base: "/playback/v1",
  start: 1794564000,
  revision: "93df695e20fa",
};
const HOUR_B: PlaybackWindowRef = {
  base: "/playback/v1",
  start: 1794567600,
  revision: "2ef62eba852e",
};

function server(answers: Record<string, { key: number; tripInstanceId: string }>) {
  const asked: string[] = [];
  const fetch = vi.fn(async (input: string) => {
    asked.push(input);
    const data = answers[input];
    return data
      ? new Response(JSON.stringify({ data }), { status: 200 })
      : new Response("{}", { status: 404 });
  });
  return { fetch, asked };
}

beforeEach(() => clearPlaybackKeys());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("usePlaybackTripOfKey when the next hour or the server fails", () => {
  it("asks once more after a failed lookup, and reads a second failure as not known", async () => {
    let calls = 0;
    const fetch = vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? new Response("", { status: 503 })
        : new Response(JSON.stringify({ data: { key: 27338401, tripInstanceId: TRIP } }), {
            status: 200,
          });
    });
    const { result } = renderHook(() =>
      usePlaybackTripOfKey(27338401, HOUR_A, { fetch, retryMs: 10 }),
    );
    await waitFor(() => expect(result.current).toEqual({ status: "ready", tripInstanceId: TRIP }));
    expect(calls).toBe(2);

    clearPlaybackKeys();
    const down = vi.fn(async () => new Response("", { status: 503 }));
    const failing = renderHook(() =>
      usePlaybackTripOfKey(27338402, HOUR_A, { fetch: down, retryMs: 10 }),
    );
    await waitFor(() => expect(down).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(failing.result.current).toEqual({ status: "missing" }));
  });
});

describe("usePlaybackTripOfKey", () => {
  it("names the trip of a key in the hour played, and misses in an hour rendered without keys", async () => {
    const { fetch } = server({
      "/playback/v1/w/1794564000/93df695e20fa/keys/27338401": {
        key: 27338401,
        tripInstanceId: TRIP,
      },
    });
    const { result, rerender } = renderHook(
      ({ key }) => usePlaybackTripOfKey(key, HOUR_A, { fetch }),
      { initialProps: { key: 27338401 } },
    );
    expect(result.current).toEqual({ status: "loading" });
    await waitFor(() => expect(result.current).toEqual({ status: "ready", tripInstanceId: TRIP }));
    rerender({ key: 27338402 });
    await waitFor(() => expect(result.current).toEqual({ status: "missing" }));
  });

  it("looks a key up afresh in a new hour when it was picked there, never carrying another train", async () => {
    const { fetch } = server({
      "/playback/v1/w/1794564000/93df695e20fa/keys/27342009": {
        key: 27342009,
        tripInstanceId: OTHER,
      },
      "/playback/v1/w/1794567600/2ef62eba852e/keys/27342009": {
        key: 27342009,
        tripInstanceId: TRIP,
      },
    });
    const first = renderHook(() => usePlaybackTripOfKey(27342009, HOUR_A, { fetch }));
    await waitFor(() => expect(first.result.current.status).toBe("ready"));
    first.unmount();
    const { result } = renderHook(() => usePlaybackTripOfKey(27342009, HOUR_B, { fetch }));
    await waitFor(() => expect(result.current).toEqual({ status: "ready", tripInstanceId: TRIP }));
  });
});

describe("usePlaybackKeyOfTrip", () => {
  it("finds the key of a train picked from the list, and misses a train the hour does not draw", async () => {
    const { fetch } = server({
      [`/playback/v1/w/1794564000/93df695e20fa/trips/${TRIP}`]: {
        key: 27338401,
        tripInstanceId: TRIP,
      },
    });
    const { result, rerender } = renderHook(
      ({ id }) => usePlaybackKeyOfTrip(id, HOUR_A, { fetch }),
      {
        initialProps: { id: TRIP },
      },
    );
    await waitFor(() => expect(result.current).toEqual({ status: "ready", key: 27338401 }));
    rerender({ id: OTHER });
    await waitFor(() => expect(result.current).toEqual({ status: "missing" }));
  });

  it("does not know at once without a window to ask", () => {
    const { result } = renderHook(() => usePlaybackKeyOfTrip(TRIP, null));
    expect(result.current).toEqual({ status: "unknown" });
  });

  it("does not know in an hour rendered without its keys", async () => {
    const fetch = vi.fn(
      async () => new Response(JSON.stringify({ error: { code: "NO_KEYS" } }), { status: 404 }),
    );
    const { result } = renderHook(() => usePlaybackKeyOfTrip(TRIP, HOUR_A, { fetch }));
    await waitFor(() => expect(result.current).toEqual({ status: "unknown" }));
  });
});

describe("useRecordedInstant", () => {
  it("follows the playback in steps of 10 s, at most every 2 s of the device clock", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ position }) => useRecordedInstant(position), {
      initialProps: { position: 1794567600 as number | null },
    });
    expect(result.current).toBe(1794567600 * 1000);
    rerender({ position: 1794567605 });
    expect(result.current).toBe(1794567600 * 1000);
    rerender({ position: 1794567612 });
    expect(result.current).toBe(1794567600 * 1000);
    act(() => vi.advanceTimersByTime(2_000));
    expect(result.current).toBe(1794567612 * 1000);
    rerender({ position: 1794560000 });
    act(() => vi.advanceTimersByTime(2_000));
    expect(result.current).toBe(1794560000 * 1000);
    rerender({ position: null });
    expect(result.current).toBeNull();
  });
});
