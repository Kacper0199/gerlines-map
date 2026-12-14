import { beforeEach, describe, expect, it } from "vitest";
import {
  clearPlaybackKeys,
  fetchKeyOfTrip,
  fetchTripOfKey,
  heldTripInWindow,
  type PlaybackWindowRef,
} from "./trip-keys.ts";

const TRIP = "e2d413cd-ae06-5f5c-acd3-77bf0376ccf1";
const OTHER = "0a1b2c3d-1111-5222-8333-444455556666";
const WINDOW: PlaybackWindowRef = {
  base: "/playback/v1",
  start: 1794567600,
  revision: "93df695e20fa",
};
const NEXT: PlaybackWindowRef = { ...WINDOW, start: 1794571200, revision: "0123456789ab" };

function server(answers: Record<string, unknown>) {
  const asked: string[] = [];
  const fetch = async (input: string) => {
    asked.push(input);
    const body = answers[input];
    if (body === "fail") throw new TypeError("offline");
    return body === undefined
      ? new Response(JSON.stringify({ error: { code: "NOT_FOUND" } }), { status: 404 })
      : new Response(JSON.stringify(body), { status: 200 });
  };
  return { fetch, asked };
}

beforeEach(() => clearPlaybackKeys());

describe("playback trip keys", () => {
  it("names the trip behind a frame key of the window played, and asks once", async () => {
    const url = "/playback/v1/w/1794567600/93df695e20fa/keys/27338001";
    const { fetch, asked } = server({ [url]: { data: { key: 27338001, tripInstanceId: TRIP } } });
    expect(await fetchTripOfKey(WINDOW, 27338001, { fetch })).toEqual({
      kind: "ok",
      tripInstanceId: TRIP,
    });
    expect(await fetchTripOfKey(WINDOW, 27338001, { fetch })).toEqual({
      kind: "ok",
      tripInstanceId: TRIP,
    });
    expect(asked).toEqual([url]);
  });

  it("finds the key of a trip in a window, which a later key lookup then knows", async () => {
    const url = `/playback/v1/w/1794571200/0123456789ab/trips/${TRIP}`;
    const { fetch, asked } = server({ [url]: { data: { key: 27341700, tripInstanceId: TRIP } } });
    expect(await fetchKeyOfTrip(NEXT, TRIP, { fetch })).toEqual({ kind: "ok", key: 27341700 });
    expect(await fetchTripOfKey(NEXT, 27341700, { fetch })).toEqual({
      kind: "ok",
      tripInstanceId: TRIP,
    });
    expect(asked).toEqual([url]);
  });

  it("reads a window without keys, an unknown key and a refused answer as missing, a failure as an error", async () => {
    const { fetch } = server({
      "/playback/v1/w/1794567600/93df695e20fa/keys/5": { data: { key: 5, tripInstanceId: "nope" } },
      "/playback/v1/w/1794567600/93df695e20fa/keys/6": "fail",
    });
    expect(await fetchTripOfKey(WINDOW, 4, { fetch })).toEqual({ kind: "not-found" });
    expect(await fetchTripOfKey(WINDOW, 5, { fetch })).toEqual({ kind: "error" });
    expect(await fetchTripOfKey(WINDOW, 6, { fetch })).toEqual({ kind: "error" });
    expect(await fetchKeyOfTrip(WINDOW, TRIP, { fetch })).toEqual({ kind: "not-found" });
  });

  it("holds the same key number of two hours apart, each with its own train", async () => {
    const { fetch, asked } = server({
      "/playback/v1/w/1794567600/93df695e20fa/keys/9": { data: { key: 9, tripInstanceId: TRIP } },
      "/playback/v1/w/1794571200/0123456789ab/keys/9": { data: { key: 9, tripInstanceId: OTHER } },
    });
    expect(await fetchTripOfKey(WINDOW, 9, { fetch })).toEqual({
      kind: "ok",
      tripInstanceId: TRIP,
    });
    expect(await fetchTripOfKey(NEXT, 9, { fetch })).toEqual({ kind: "ok", tripInstanceId: OTHER });
    expect(heldTripInWindow(WINDOW, 9)).toBe(TRIP);
    expect(heldTripInWindow(NEXT, 9)).toBe(OTHER);
    expect(await fetchKeyOfTrip(WINDOW, TRIP, { fetch })).toEqual({ kind: "ok", key: 9 });
    expect(asked).toHaveLength(2);
  });

  it("tells an hour rendered without its keys from a train the hour does not hold", async () => {
    const fetch = async () =>
      new Response(JSON.stringify({ error: { code: "NO_KEYS", message: "x" } }), { status: 404 });
    expect(await fetchKeyOfTrip(WINDOW, TRIP, { fetch })).toEqual({ kind: "no-keys" });
    expect(await fetchTripOfKey(WINDOW, 4, { fetch })).toEqual({ kind: "no-keys" });
  });
});
