// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import type { PlaybackState } from "../../live/playback/driver.ts";
import type { RenderedDay } from "../days.ts";
import { dockTakes, runPlaybackKey } from "./use-playback-keys.ts";

const START = Date.parse("2026-11-12T23:00:00Z") / 1000;
const day: RenderedDay = {
  key: "2026-11-13",
  start: START,
  end: START + 86_400,
  hours: [START + 36_000],
};

function element(html: string): Element {
  document.body.innerHTML = html;
  return document.querySelector("[data-target]") as Element;
}

describe("dockTakes", () => {
  it("leaves text fields and popups alone", () => {
    expect(dockTakes("k", element("<input data-target />"))).toBe(false);
    expect(dockTakes("k", element("<div role='dialog'><button data-target></button></div>"))).toBe(
      false,
    );
  });

  it("leaves space to a button and the arrows to the map and the slider", () => {
    const inDock = "<div data-slot='time-dock'><button data-target></button></div>";
    expect(dockTakes(" ", element(inDock))).toBe(false);
    expect(dockTakes("ArrowLeft", element(inDock))).toBe(true);
    expect(dockTakes("ArrowLeft", element("<canvas data-target></canvas>"))).toBe(false);
    expect(
      dockTakes(
        "Home",
        element("<div data-slot='time-dock'><input type='range' data-target /></div>"),
      ),
    ).toBe(false);
    expect(dockTakes("ArrowLeft", document.body)).toBe(true);
  });
});

describe("runPlaybackKey", () => {
  const playbackOf = (state: Partial<PlaybackState> | null) => ({
    state: state as PlaybackState | null,
    start: vi.fn(),
    seek: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
  });

  it("starts the day at its first ready hour", () => {
    const playback = playbackOf(null);
    runPlaybackKey({ do: "toggle" }, day, playback);
    expect(playback.start).toHaveBeenCalledWith(START + 36_000);
    runPlaybackKey({ do: "step", by: 60 }, day, playback);
    expect(playback.start).toHaveBeenCalledTimes(1);
  });

  it("adds up steps pressed while the map still jumps", () => {
    const playback = playbackOf({ playing: true, phase: "seeking", position: START + 36_000 });
    const aimed = runPlaybackKey({ do: "step", by: 300 }, day, playback);
    expect(runPlaybackKey({ do: "step", by: 300 }, day, playback, aimed)).toBe(START + 36_600);
  });

  it("pauses, plays, steps and goes to the start", () => {
    const playback = playbackOf({ playing: true, phase: "playing", position: START + 37_000 });
    runPlaybackKey({ do: "toggle" }, day, playback);
    expect(playback.pause).toHaveBeenCalled();
    runPlaybackKey({ do: "step", by: 60 }, day, playback);
    expect(playback.seek).toHaveBeenLastCalledWith(START + 37_060);
    runPlaybackKey({ do: "start" }, day, playback);
    expect(playback.seek).toHaveBeenLastCalledWith(START + 36_000);
    runPlaybackKey({ do: "end" }, day, playback);
    expect(playback.seek).toHaveBeenLastCalledWith(START + 39_599);
  });

  it("starts at the last playable second on End before a playback runs", () => {
    const playback = playbackOf(null);
    runPlaybackKey({ do: "end" }, day, playback);
    expect(playback.start).toHaveBeenCalledWith(START + 39_599);
  });
});
