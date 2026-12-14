// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import type { StatsNetwork } from "@gerlines/schema/stats";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axeViolations } from "../../test/helpers/axe.ts";
import { boundForPanels } from "../../test/helpers/load.ts";
import { TimeDock } from "../components/shell/dock/TimeDock.tsx";
import { StationPanel } from "../components/station/StationPanel.tsx";
import type { PlaybackState } from "../live/playback/driver.ts";
import type { DataStatus } from "../motion/protocol.ts";
import { usePlaybackStore } from "../playback/store.ts";
import { resetPanelStore, usePanelOpen, usePanelStore } from "../state/panel-store.ts";
import { resetPlaceStore, usePlaceStore } from "../state/place-store.ts";
import { initialState, useAppStore } from "../state/store.ts";
import land from "../stats/fixtures/land-by-2025-11.json" with { type: "json" };
import network from "../stats/fixtures/network-2025-11.json" with { type: "json" };
import station from "../stats/fixtures/station-2025-11.json" with { type: "json" };
import train from "../stats/fixtures/train-596-2025-11.json" with { type: "json" };
import StatsPanel from "../stats/StatsPanel.tsx";
import { initialStatsState, useStatsStore } from "../stats/store.ts";

boundForPanels();

vi.mock("../stats/use-laender.ts", () => ({
  useLaender: () => [{ code: "DE-BY", names: { en: "Bavaria", de: "Bayern", pl: "Bawaria" } }],
}));

const HOUR = 3600;

/** A weekday noon in Berlin: the instant every test reads as now unless it names another one. */
const NOON_MS = Date.parse("2026-11-13T11:00:00Z");

/** Berlin wall times around midnight and the two changes of the clock, read as now by the timeline. */
const INSTANTS = [
  ["noon", NOON_MS],
  ["23:59 in Berlin", Date.parse("2026-11-13T22:59:00Z")],
  ["00:01 in Berlin", Date.parse("2026-11-13T23:01:00Z")],
  ["01:59 in Berlin before the clock goes forward", Date.parse("2026-03-29T00:59:00Z")],
  ["03:00 in Berlin after the clock went forward", Date.parse("2026-03-29T01:00:00Z")],
  ["the first 02:30 in Berlin when the clock goes back", Date.parse("2026-10-25T00:30:00Z")],
  ["the second 02:30 in Berlin when the clock went back", Date.parse("2026-10-25T01:30:00Z")],
] as const;

let LAST = 0;

/** Freezes the wall clock at `atMs` and starts the recorded hours and the map's time from it. */
function freezeAt(atMs: number): void {
  vi.setSystemTime(atMs);
  const now = Math.floor(atMs / 1000);
  LAST = Math.floor((now - 1800 - HOUR) / HOUR) * HOUR;
  useAppStore.setState({ status: { ...STATUS, dataTimeMs: (LAST + 600) * 1000 } });
}

const STATUS: DataStatus = {
  state: "recorded",
  dataTimeMs: 0,
  trips: 1,
  realtime: 1,
  untracked: 0,
  counts: { hsr: 0, ld: 0, night: 0, rfast: 0, reg: 1, sbahn: 0, foreign: 0 },
  error: undefined,
};

const STATION = {
  id: "4eda9b92-2ddf-5610-b59b-ed665a8b2610",
  name: "Köln Hbf",
  lon: 6.958729,
  lat: 50.94303,
  eva: 8000207,
  dhid: "de:05315:11201",
  lines: ["RE1", "RE5", "S11"],
  trainsToday: 1207,
};

function playbackState(overrides: Partial<PlaybackState> = {}): PlaybackState {
  return {
    phase: "playing",
    playing: true,
    position: LAST + 600,
    speed: 1,
    windowStart: LAST,
    windowEnd: LAST + HOUR,
    error: null,
    notice: null,
    ...overrides,
  };
}

function hoursAnswer(): Response {
  return new Response(
    JSON.stringify({
      data: {
        windows: [LAST, LAST - HOUR].map((start) => ({
          start,
          end: start + HOUR,
          revision: "abcdef012345",
          shapeEpoch: 3,
        })),
        limits: { windowSeconds: HOUR, maxAgeSeconds: 7 * 24 * HOUR, settleSeconds: 1800 },
      },
    }),
    { status: 200 },
  );
}

beforeEach(async () => {
  await changeLocale("en");
  useAppStore.setState({ ...initialState(), status: STATUS });
  freezeAt(NOON_MS);
  resetPlaceStore();
  resetPanelStore();
  usePlaybackStore.setState({
    panelOpen: false,
    state: null,
    list: null,
    listStatus: "idle",
    speed: 1,
    send: () => undefined,
  });
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("station card", () => {
  it("has no axe violations for a station, a missing one and a failed one, on desktop and phone", async () => {
    usePlaceStore.getState().selectStation(STATION);
    for (const phone of [false, true]) {
      const { container } = render(<StationPanel phone={phone} />);
      expect(await axeViolations(container)).toEqual([]);
      cleanup();
    }
    resetPlaceStore();
    usePlaceStore.setState({ missingStation: { id: STATION.id, reason: "not-found" } });
    const missing = render(<StationPanel phone={false} />);
    expect(await axeViolations(missing.container)).toEqual([]);
    cleanup();
    usePlaceStore.setState({ missingStation: { id: STATION.id, reason: "error" } });
    const failed = render(<StationPanel phone />);
    expect(await axeViolations(failed.container)).toEqual([]);
  });
});

describe.each(INSTANTS)("timeline at %s", (_, atMs) => {
  beforeEach(() => freezeAt(atMs));

  it("has no axe violations picking an hour, playing, and after an error", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(hoursAnswer());
    usePlaybackStore.getState().openPanel();
    const picking = render(<TimeDock />);
    await screen.findByRole("slider", { name: "Time of the day" });
    expect(await axeViolations(picking.container)).toEqual([]);
    cleanup();
    usePlaybackStore.setState({ state: playbackState() });
    const playing = render(<TimeDock />);
    await screen.findByRole("button", { name: "Back to live" });
    expect(await axeViolations(playing.container)).toEqual([]);
    cleanup();
    usePlaybackStore.setState({ state: playbackState({ playing: false, error: "offline" }) });
    const failed = render(<TimeDock />);
    await screen.findByRole("alert");
    expect(await axeViolations(failed.container)).toEqual([]);
  });

  it("moves the focus into the timeline when History opens it, and back to History on Escape", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(hoursAnswer());
    const user = userEvent.setup();
    usePlaybackStore.setState({ send: () => undefined });
    render(<TimeDock />);
    await user.click(screen.getByRole("button", { name: "History" }));
    const panel = await screen.findByRole("region", { name: "Playback of a past hour" });
    const heading = panel.querySelector("h2");
    await waitFor(() => expect(document.activeElement).toBe(heading));
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "History" })),
    );
  });

  it("does not pull the focus when the timeline opens from a link while focus is elsewhere", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(hoursAnswer());
    render(
      <>
        <button type="button">Elsewhere</button>
        <TimeDock />
      </>,
    );
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    elsewhere.focus();
    act(() => usePlaybackStore.getState().openPanel());
    await screen.findByRole("region", { name: "Playback of a past hour" });
    expect(document.activeElement).toBe(elsewhere);
  });
});

describe("timeline on the night the clock goes back", () => {
  it("names the map's time in Berlin summer time at the second 02:30, ten minutes past the hour before", async () => {
    freezeAt(Date.parse("2026-10-25T01:30:00Z"));
    vi.spyOn(globalThis, "fetch").mockResolvedValue(hoursAnswer());
    usePlaybackStore.getState().openPanel();
    render(<TimeDock />);
    const slider = await screen.findByRole("slider", { name: "Time of the day" });
    expect(Number((slider as HTMLInputElement).value)).toBe(
      Date.parse("2026-10-25T00:10:00Z") / 1000,
    );
    expect(slider.getAttribute("aria-valuetext")).toBe("02:10");
  });
});

function StatsSlotHost() {
  return usePanelOpen("stats") ? <StatsPanel phone={false} /> : null;
}

describe("statistics", () => {
  function stub() {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(network as unknown as StatsNetwork))),
    );
  }

  beforeEach(() => {
    usePanelStore.getState().open("stats");
    useStatsStore.setState({
      ...initialStatsState(),
      period: { kind: "month", year: 2025, month: 11 },
    });
  });

  it.each([
    ["desktop", false],
    ["phone", true],
  ] as const)(
    "has no axe violations while loading and with the network figures, %s",
    async (_, phone) => {
      stub();
      const { container } = render(<StatsPanel phone={phone} />);
      expect(await axeViolations(container)).toEqual([]);
      await screen.findByText(/trains/i);
      expect(await axeViolations(container)).toEqual([]);
    },
  );

  const AREAS = [
    { area: { kind: "land", code: "DE-BY" }, path: "/lands/DE-BY", body: land },
    {
      area: { kind: "station", id: station.station.id, name: station.station.name },
      path: `/stations/${station.station.id}`,
      body: station,
    },
    { area: { kind: "train", number: "596" }, path: "/trains/596", body: train },
  ] as const;

  it.each(
    AREAS.flatMap((entry) =>
      [false, true].map((tables) => ({
        ...entry,
        tables,
        name: `a ${entry.area.kind} with ${tables ? "tables" : "charts"}`,
      })),
    ),
  )("has no axe violations for $name", async ({ area, path, body, tables }) => {
    const read = vi.fn(
      async (input: string) => new Response(JSON.stringify(input.includes(path) ? body : network)),
    );
    vi.stubGlobal("fetch", read);
    useStatsStore.setState({ kind: area.kind, area, tables });
    const { container } = render(<StatsPanel phone={false} />);
    await waitFor(() => expect(container.querySelector("[aria-busy=false]")).toBeTruthy());
    expect(read.mock.calls.some(([input]) => input.includes(path))).toBe(true);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("gives the focus back to the Statistics button when the panel closes", async () => {
    stub();
    const user = userEvent.setup();
    render(
      <>
        <button type="button" data-slot="stats-button">
          Statistics
        </button>
        <StatsSlotHost />
      </>,
    );
    await user.click(screen.getByRole("button", { name: "Close statistics" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText("Statistics")));
  });

  it("closes with Escape", async () => {
    stub();
    render(<StatsPanel phone={false} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(usePanelStore.getState().active).toBeNull();
  });
});
