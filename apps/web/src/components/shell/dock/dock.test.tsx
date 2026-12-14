// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlaybackState } from "../../../live/playback/driver.ts";
import type { DataStatus, PlaybackCommand } from "../../../motion/protocol.ts";
import { usePlaybackStore } from "../../../playback/store.ts";
import { initialState, useAppStore } from "../../../state/store.ts";
import { TimeDock } from "./TimeDock.tsx";

/** The bar is a lazy module; its first import can pass the default second on a loaded machine. */
const LAZY_BAR = { timeout: 5000 };
const HOUR = 3600;
const NOV_13 = Date.parse("2026-11-12T23:00:00Z") / 1000;
const HOURS = [6, 7, 8, 16, 17].map((hour) => NOV_13 + hour * HOUR);
const EARLIER_DAY = NOV_13 - 24 * HOUR + 16 * HOUR;

const STATUS: DataStatus = {
  state: "live",
  dataTimeMs: (NOV_13 + 16 * HOUR + 20 * 60) * 1000,
  trips: 1,
  realtime: 1,
  untracked: 0,
  counts: { hsr: 0, ld: 0, night: 0, rfast: 0, reg: 1, sbahn: 0, foreign: 0 },
  error: undefined,
};

function listBody(starts: readonly number[]) {
  return {
    data: {
      windows: starts.map((start) => ({
        start,
        end: start + HOUR,
        revision: "0123456789ab",
        shapeEpoch: 1,
      })),
      limits: { windowSeconds: HOUR, maxAgeSeconds: 7 * 86_400, settleSeconds: 1800 },
    },
  };
}

function playing(overrides: Partial<PlaybackState> = {}): PlaybackState {
  return {
    phase: "playing",
    playing: true,
    position: NOV_13 + 16 * HOUR + 20 * 60,
    speed: 1,
    windowStart: NOV_13 + 16 * HOUR,
    windowEnd: NOV_13 + 17 * HOUR,
    error: null,
    notice: null,
    ...overrides,
  };
}

let sent: PlaybackCommand[] = [];

beforeEach(async () => {
  await changeLocale("en", { persist: false });
  useAppStore.setState({ ...initialState(), status: STATUS });
  sent = [];
  usePlaybackStore.setState({
    panelOpen: false,
    state: null,
    list: null,
    listStatus: "idle",
    speed: 1,
    send: (command) => sent.push(command),
  });
  vi.stubGlobal(
    "fetch",
    async () => new Response(JSON.stringify(listBody([...HOURS, EARLIER_DAY])), { status: 200 }),
  );
});
afterEach(() => {
  cleanup();
  usePlaybackStore.setState({ panelOpen: false, state: null, list: null, send: null });
  vi.unstubAllGlobals();
});

const dock = () => document.querySelector("[data-slot=time-dock]") as HTMLElement;

async function grow() {
  const user = userEvent.setup();
  render(<TimeDock />);
  await user.click(screen.getByRole("button", { name: "History" }));
  await screen.findByRole("slider", { name: "Time of the day" }, LAZY_BAR);
  return user;
}

describe("TimeDock", () => {
  it("is one pill with the state of the data, its time and day, and History", () => {
    render(<TimeDock />);
    expect(dock().getAttribute("data-grown")).toBe("false");
    expect(dock().className).toContain("glass-chrome");
    expect(dock().className).toContain("rounded-pill");
    expect(dock().textContent).toBe("LiveLive16:2013 NovHistory".replace(" ", " "));
    expect(screen.getByRole("button", { name: "Live. Show the data sources" })).toBeTruthy();
  });

  it("draws the live dot in the live colour only while the data is live", () => {
    const { unmount } = render(<TimeDock />);
    expect(document.querySelector("[data-slot=status-trigger] [data-live]")).not.toBeNull();
    unmount();
    useAppStore.setState({ status: { ...STATUS, state: "recorded" } });
    render(<TimeDock />);
    expect(document.querySelector("[data-slot=status-trigger] [data-live]")).toBeNull();
    expect(dock().textContent).toContain("Recorded sample");
  });

  it("offers no History where no live map can play a past hour", () => {
    usePlaybackStore.setState({ send: null });
    render(<TimeDock />);
    expect(screen.queryByRole("button", { name: "History" })).toBeNull();
  });

  it("grows into the playback bar on History: the newest rendered day, its ruler and the way out", async () => {
    const user = await grow();
    expect(dock().getAttribute("data-grown")).toBe("true");
    expect(screen.getByRole("region", { name: "Playback of a past hour" })).toBeTruthy();
    const day = screen.getByRole("button", { name: /^Day of the playback/ });
    expect(day.getAttribute("aria-label")).toBe("Day of the playback, Fri 13 Nov");
    await user.click(day);
    const ready = await screen.findAllByRole("button", { name: /of 24 hours ready$/ });
    expect(ready.map((button) => button.getAttribute("aria-label")?.split(",")[0])).toEqual([
      "Thu 12 November",
      "Fri 13 November",
    ]);
    await user.keyboard("{Escape}");
    expect(document.querySelectorAll("[data-slot=day-ruler-span]")).toHaveLength(2);
    expect(screen.queryByText(/Pick a time\./)).toBeNull();
    await user.click(screen.getByRole("button", { name: "About these figures" }));
    expect(await screen.findByText(/Pick a time\./)).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Close the timeline" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back to live" })).toBeNull();
  });

  it("starts a playback at the time picked on the ruler, moved into a rendered hour", async () => {
    await grow();
    const slider = screen.getByRole("slider", { name: "Time of the day" });
    fireEvent.change(slider, { target: { value: String(NOV_13 + 7 * HOUR + 600) } });
    fireEvent.keyUp(slider, { key: "ArrowRight" });
    expect(sent).toEqual([
      { action: "start", at: NOV_13 + 7 * HOUR + 600, speed: 1, playing: true },
    ]);
    sent = [];
    fireEvent.change(slider, { target: { value: String(NOV_13 + 12 * HOUR) } });
    fireEvent.keyUp(slider, { key: "ArrowRight" });
    expect(sent).toEqual([{ action: "start", at: NOV_13 + 9 * HOUR - 1, speed: 1, playing: true }]);
  });

  it("shows the transport while a playback runs: pause, the clock, steps, speeds, the day and Back to live", async () => {
    const user = await grow();
    act(() => usePlaybackStore.getState().setState(playing()));
    expect(document.querySelector("[data-slot=playback-clock]")?.textContent).toBe("16:20:00");
    await user.click(screen.getByRole("button", { name: "Pause" }));
    await user.click(screen.getByRole("button", { name: "Forward 5 minutes" }));
    await user.click(screen.getByRole("button", { name: "Back 5 minutes" }));
    await user.click(screen.getByRole("radio", { name: "10x" }));
    expect(sent).toEqual([
      { action: "pause" },
      { action: "seek", at: NOV_13 + 16 * HOUR + 25 * 60 },
      { action: "seek", at: NOV_13 + 16 * HOUR + 15 * 60 },
      { action: "speed", speed: 10 },
    ]);
  });

  it("merges ruler keys during a playback into the browser history step instead of adding a pick each", async () => {
    await grow();
    act(() => usePlaybackStore.getState().setState(playing()));
    const before = usePlaybackStore.getState().lastPick;
    const slider = screen.getByRole("slider", { name: "Time of the day" });
    slider.focus();
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    fireEvent.keyUp(slider, { key: "ArrowRight" });
    fireEvent.keyDown(slider, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyUp(slider, { key: "ArrowRight" });
    expect(sent).toEqual([
      { action: "seek", at: NOV_13 + 16 * HOUR + 21 * 60 },
      { action: "seek", at: NOV_13 + 16 * HOUR + 25 * 60 },
    ]);
    expect(usePlaybackStore.getState().lastPick).toBe(before);
  });

  it("keeps a step inside the rendered hours", async () => {
    const user = await grow();
    act(() => usePlaybackStore.getState().setState(playing({ position: NOV_13 + 16 * HOUR + 60 })));
    await user.click(screen.getByRole("button", { name: "Back 5 minutes" }));
    expect(sent).toEqual([{ action: "seek", at: NOV_13 + 16 * HOUR }]);
  });

  it("steps from the edge of a gap over it, in the direction of the step", async () => {
    const user = await grow();
    act(() => usePlaybackStore.getState().setState(playing({ position: NOV_13 + 16 * HOUR })));
    await user.click(screen.getByRole("button", { name: "Back 5 minutes" }));
    expect(sent).toEqual([{ action: "seek", at: NOV_13 + 9 * HOUR - 1 }]);
    sent.length = 0;
    act(() => usePlaybackStore.getState().setState(playing({ position: NOV_13 + 9 * HOUR - 1 })));
    await user.click(screen.getByRole("button", { name: "Forward 5 minutes" }));
    expect(sent).toEqual([{ action: "seek", at: NOV_13 + 16 * HOUR }]);
  });

  it("moves to the same time of another day when that hour is rendered there", async () => {
    const user = await grow();
    act(() => usePlaybackStore.getState().setState(playing()));
    await user.click(screen.getByRole("button", { name: /^Day of the playback/ }));
    await user.click(await screen.findByRole("button", { name: /^Thu 12 November/ }));
    expect(sent).toEqual([{ action: "seek", at: EARLIER_DAY + 20 * 60 }]);
  });

  it("ends the playback and shrinks back with Back to live, focus on History", async () => {
    const user = await grow();
    act(() => usePlaybackStore.getState().setState(playing()));
    await user.click(screen.getByRole("button", { name: "Back to live" }));
    expect(sent).toEqual([{ action: "stop" }]);
    expect(usePlaybackStore.getState().panelOpen).toBe(false);
    act(() => usePlaybackStore.getState().setState(null));
    expect(dock().getAttribute("data-grown")).toBe("false");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "History" })),
    );
  });

  it("takes the focus from the History quick entry that grew it and gives it back when it closes", async () => {
    render(
      <>
        <nav data-slot="quick-entries">
          <button
            type="button"
            data-slot="history-entry"
            onClick={() => usePlaybackStore.getState().openPanel()}
          >
            History entry
          </button>
        </nav>
        <TimeDock />
      </>,
    );
    const entry = screen.getByRole("button", { name: "History entry" });
    entry.focus();
    fireEvent.click(entry);
    await screen.findByRole("slider", { name: "Time of the day" }, LAZY_BAR);
    const heading = document.querySelector("[data-slot=playback-panel] > h2");
    await waitFor(() => expect(document.activeElement).toBe(heading));

    fireEvent.keyDown(heading as HTMLElement, { key: "Escape" });
    expect(dock().getAttribute("data-grown")).toBe("false");
    await waitFor(() => expect(document.activeElement).toBe(entry));
  });

  it("leaves the focus on a control outside the quick entries when History grows", async () => {
    render(
      <>
        <button type="button">Elsewhere</button>
        <TimeDock />
      </>,
    );
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    elsewhere.focus();
    act(() => usePlaybackStore.getState().openPanel());
    await screen.findByRole("slider", { name: "Time of the day" }, LAZY_BAR);
    expect(document.activeElement).toBe(elsewhere);
  });

  it("names the last ready hour of the newest day once, the same at rest and during a playback", async () => {
    await grow();
    const limit = () => document.querySelectorAll("[data-slot=ribbon-waiting-for]");
    expect([...limit()].map((line) => line.textContent)).toEqual([
      "Hours after 18:00 are not ready yet",
    ]);
    act(() => usePlaybackStore.getState().setState(playing()));
    expect([...limit()].map((line) => line.textContent)).toEqual([
      "Hours after 18:00 are not ready yet",
    ]);
    expect(dock().textContent).not.toContain("Known up to");
  });

  it("keeps only its head row and the ruler while slim, so a train card under it keeps the map", async () => {
    usePlaybackStore.setState({ state: playing() });
    render(<TimeDock slim />);
    expect(dock().getAttribute("data-slim")).toBe("true");
    expect(await screen.findByRole("button", { name: "Back to live" }, LAZY_BAR)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
    expect(screen.getByRole("slider", { name: "Time of the day" })).toBeTruthy();
    expect(screen.queryByRole("radio", { name: "10x" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Day of the playback/ })).toBeNull();
    expect(document.querySelector("[data-slot=day-ribbon]")).toBeNull();
    expect(document.querySelector("[data-slot=ribbon-notes]")).toBeNull();
  });

  it("stays grown while a playback runs, also when it started from a link", async () => {
    usePlaybackStore.setState({ state: playing() });
    render(<TimeDock />);
    expect(dock().getAttribute("data-grown")).toBe("true");
    expect(await screen.findByRole("button", { name: "Back to live" })).toBeTruthy();
  });

  it("closes with Escape and names each problem in one alert region", async () => {
    await grow();
    act(() => usePlaybackStore.getState().setState(playing({ notice: "not_rendered" })));
    expect(screen.getByRole("alert").textContent).toBe("This hour has not been rendered.");
    fireEvent.keyDown(screen.getByRole("slider", { name: "Time of the day" }), { key: "Escape" });
    expect(sent).toEqual([{ action: "stop" }]);
    expect(usePlaybackStore.getState().panelOpen).toBe(false);
  });

  it("keeps the picked time on Escape from a step or a speed, and leaves from its own close", async () => {
    const user = await grow();
    act(() => usePlaybackStore.getState().setState(playing()));
    await user.click(screen.getByRole("button", { name: "Forward 5 minutes" }));
    sent = [];
    fireEvent.keyDown(screen.getByRole("button", { name: "Forward 5 minutes" }), { key: "Escape" });
    fireEvent.keyDown(screen.getByRole("radio", { name: "10x" }), { key: "Escape" });
    expect(sent).toEqual([]);
    expect(dock().getAttribute("data-grown")).toBe("true");
    fireEvent.keyDown(screen.getByRole("button", { name: "Back to live" }), { key: "Escape" });
    expect(sent).toEqual([{ action: "stop" }]);
  });

  it("names why an address time could not be played once the map is live again", async () => {
    await grow();
    act(() => usePlaybackStore.setState({ state: null, refused: "too_old" }));
    expect(screen.getByRole("alert").textContent).toBe("Playback reaches back 7 days.");
    act(() => usePlaybackStore.getState().closePanel());
    expect(usePlaybackStore.getState().refused).toBeNull();
  });

  it("says when the list cannot be loaded and offers to try again and to close", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 }));
    const user = userEvent.setup();
    render(<TimeDock />);
    await user.click(screen.getByRole("button", { name: "History" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("The list of hours could not be loaded."),
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Close the timeline" }));
    expect(dock().getAttribute("data-grown")).toBe("false");
  });

  it("says when no hour is ready", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(listBody([])), { status: 200 }));
    const user = userEvent.setup();
    render(<TimeDock />);
    await user.click(screen.getByRole("button", { name: "History" }));
    expect(await screen.findByText("No past hours can be replayed yet.")).toBeTruthy();
  });

  it("speaks German in the bar", async () => {
    await changeLocale("de", { persist: false });
    const user = userEvent.setup();
    render(<TimeDock />);
    await user.click(screen.getByRole("button", { name: "Rückblick" }));
    expect(await screen.findByRole("slider", { name: "Uhrzeit des Tages" })).toBeTruthy();
    act(() => usePlaybackStore.getState().setState(playing()));
    expect(screen.getByRole("button", { name: "5 Minuten zurück" })).toBeTruthy();
  });
});

describe("the day in the dock while the data is out", () => {
  afterEach(() => vi.unstubAllGlobals());

  function screenIs(phone: boolean) {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: phone && (query === "(max-width: 640px)" || query === "(max-width: 1100px)"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
  }

  function dayClasses(state: DataStatus["state"]): string[] {
    useAppStore.setState({
      status: {
        ...useAppStore.getState().status,
        state,
        ...(state === "error" ? { error: "upstream_unavailable" as const } : {}),
      },
    });
    render(<TimeDock />);
    const day = document.querySelector("[data-slot=dock-day]");
    expect(day?.textContent).toMatch(/^13\sNov(ember)?$/);
    return day?.className.split(" ") ?? [];
  }

  it("is only read out on a phone, rather than cut beside the long state", () => {
    screenIs(true);
    expect(dayClasses("error")).toContain("sr-only");
  });

  it("is only read out on a phone while the data is stale", () => {
    screenIs(true);
    expect(dayClasses("stale")).toContain("sr-only");
  });

  it("stays visible on a phone while the data is live", () => {
    screenIs(true);
    expect(dayClasses("live")).not.toContain("sr-only");
  });

  it("stays visible on the desktop during an error", () => {
    screenIs(false);
    expect(dayClasses("error")).not.toContain("sr-only");
  });
});
