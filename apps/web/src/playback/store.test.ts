import { beforeEach, describe, expect, it } from "vitest";
import type { PlaybackCommand } from "../motion/protocol.ts";
import { usePlaybackStore } from "./store.ts";

let sent: PlaybackCommand[] = [];

beforeEach(() => {
  sent = [];
  usePlaybackStore.setState({ lastPick: null, send: (command) => sent.push(command) });
});

describe("seeks in the playback store", () => {
  it("counts a time picked on the ruler or the ribbon as a pick", () => {
    usePlaybackStore.getState().seek(1000, true);
    expect(usePlaybackStore.getState().lastPick).toEqual({ count: 1, at: 1000 });
    expect(sent).toEqual([{ action: "seek", at: 1000 }]);
  });

  it("does not count a step or a held arrow key, which only moves the time", () => {
    usePlaybackStore.getState().seek(1000);
    usePlaybackStore.getState().seek(1060);
    expect(usePlaybackStore.getState().lastPick).toBeNull();
    expect(sent).toHaveLength(2);
  });
});

describe("a playback that cannot open", () => {
  const refused = {
    phase: "error" as const,
    playing: true,
    position: 1_700_000_000,
    speed: 1,
    windowStart: null,
    windowEnd: null,
    error: "too_old" as const,
    notice: null,
  };

  it("goes back to live and keeps the reason for the open dock instead of waiting for trains", () => {
    usePlaybackStore.setState({ refused: null, panelOpen: false });
    usePlaybackStore.getState().setState(refused);
    expect(sent).toEqual([{ action: "stop" }]);
    expect(usePlaybackStore.getState().refused).toBe("too_old");
    expect(usePlaybackStore.getState().panelOpen).toBe(true);
  });

  it("keeps waiting while only the connection is down, and forgets the reason on a new start", () => {
    usePlaybackStore.setState({ refused: null });
    usePlaybackStore.getState().setState({ ...refused, error: "offline" });
    expect(sent).toEqual([]);
    usePlaybackStore.setState({ refused: "too_old" });
    usePlaybackStore.getState().start(1_700_000_000);
    expect(usePlaybackStore.getState().refused).toBeNull();
  });
});
