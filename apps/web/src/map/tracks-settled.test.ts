import { describe, expect, it } from "vitest";
import type { DataStatus } from "../motion/protocol.ts";
import { ERROR_SETTLES_MS, TracksSettled } from "./tracks-settled.ts";

const status = (patch: Partial<DataStatus>) => ({ state: "live", ...patch }) as DataStatus;

describe("TracksSettled", () => {
  it("is settled once almost every train has its track, never while loading", () => {
    const tracks = new TracksSettled();
    expect(tracks.settled(status({ state: "loading", tracksReady: true }), 0)).toBe(false);
    expect(tracks.settled(status({ tracksReady: false }), 0)).toBe(false);
    expect(tracks.settled(status({ tracksReady: true }), 0)).toBe(true);
    expect(tracks.settled(status({ state: "recorded" }), 0)).toBe(true);
  });

  it("counts a live error as settled only once it has lasted, and starts again after a recovery", () => {
    const tracks = new TracksSettled();
    const error = status({ state: "error", tracksReady: false });
    expect(tracks.settled(error, 1000)).toBe(false);
    expect(tracks.settled(error, 1000 + ERROR_SETTLES_MS - 1)).toBe(false);
    expect(tracks.settled(status({ state: "loading" }), 1000 + ERROR_SETTLES_MS)).toBe(false);
    expect(tracks.settled(error, 2000 + ERROR_SETTLES_MS)).toBe(false);
    expect(tracks.settled(error, 2000 + 2 * ERROR_SETTLES_MS)).toBe(true);
  });
});
