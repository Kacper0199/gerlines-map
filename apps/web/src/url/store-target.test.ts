// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cachedTripOfKey, clearTripCache } from "../hooks/use-frame-trip.ts";
import { clearPlaybackKeys } from "../live/playback/trip-keys.ts";
import { usePlaybackStore } from "../playback/store.ts";
import { useReachStore } from "../reach/store.ts";
import { resetPlaceStore, usePlaceStore } from "../state/place-store.ts";
import { browserApplyStores, browserTrainOfKey, selectionSnapshot } from "./store-target.ts";

const OLD = "6f1c2a7e-6c3b-5d55-9a43-2f6b8e0c1d11";
const NEW = "0a1b2c3d-1111-5222-8333-444455556666";

function answer(id: string): Response {
  return new Response(JSON.stringify({ tripInstanceId: id }), { status: 200 });
}

beforeEach(() => {
  clearTripCache();
  clearPlaybackKeys();
});
afterEach(() => vi.unstubAllGlobals());

describe("browserTrainOfKey", () => {
  it("seeds the frame key cache with the answer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer(OLD)),
    );
    expect(await browserTrainOfKey(7)).toBe(OLD);
    expect(cachedTripOfKey(7)).toBe(OLD);
  });

  it("does not seed an answer from before an epoch change and asks again", async () => {
    let release: (response: Response) => void = () => undefined;
    const fetch = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      )
      .mockImplementationOnce(async () => answer(NEW));
    vi.stubGlobal("fetch", fetch);
    const pending = browserTrainOfKey(7);
    await Promise.resolve();
    clearTripCache();
    release(answer(OLD));
    expect(await pending).toBe(NEW);
    expect(cachedTripOfKey(7)).toBe(NEW);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("names a frame key of a playback by the keys of the hour played, never by the live keys", async () => {
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        asked.push(input);
        return new Response(JSON.stringify({ data: { key: 7, tripInstanceId: NEW } }), {
          status: 200,
        });
      }),
    );
    const state = {
      phase: "paused" as const,
      playing: false,
      position: 1794568000,
      speed: 1,
      windowStart: 1794567600,
      windowEnd: 1794571200,
      error: null,
      notice: null,
    };
    usePlaybackStore.setState({ state: { ...state, windowRevision: null } });
    expect(await browserTrainOfKey(7)).toBeNull();
    expect(browserApplyStores().knownTrainOfKey(7)).toBeNull();
    usePlaybackStore.setState({ state: { ...state, windowRevision: "2ef62eba852e" } });
    expect(await browserTrainOfKey(7)).toBe(NEW);
    expect(browserApplyStores().knownTrainOfKey(7)).toBe(NEW);
    expect(asked).toEqual(["/playback/v1/w/1794567600/2ef62eba852e/keys/7"]);
    expect(cachedTripOfKey(7)).toBeNull();
    usePlaybackStore.setState({ state: null });
  });

  it("gives no train and seeds nothing when the epoch changes on every try", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        clearTripCache();
        return answer(OLD);
      }),
    );
    expect(await browserTrainOfKey(7)).toBeNull();
    expect(cachedTripOfKey(7)).toBeNull();
  });
});

it("keeps the reach in the address while its station still loads, so Back adds and changes no entry", () => {
  usePlaceStore.getState().setPendingStation(OLD);
  useReachStore.getState().open(OLD, 75);
  expect(selectionSnapshot()).toMatchObject({ stationId: OLD, reach: 75 });
  usePlaceStore.getState().setPendingStation(NEW);
  expect(selectionSnapshot().reach).toBeUndefined();
  useReachStore.getState().close();
  resetPlaceStore();
});
