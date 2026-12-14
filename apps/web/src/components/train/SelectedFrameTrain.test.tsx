// @vitest-environment happy-dom
import type { TrainDetail } from "@gerlines/schema";
import { TooltipProvider } from "@gerlines/ui";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { boundForPanels } from "../../../test/helpers/load.ts";
import { clearTripCache, useTripOfKey } from "../../hooks/use-frame-trip.ts";
import { clearPlaybackKeys } from "../../live/playback/trip-keys.ts";
import type { DataStatus, LiveSelectionInfo } from "../../motion/protocol.ts";
import { usePlaybackStore } from "../../playback/store.ts";
import { initialState, useAppStore } from "../../state/store.ts";
import { DesktopShell } from "../shell/DesktopShell.tsx";
import { notePickedTrain } from "./picked-trains.ts";
import { SelectedTrain } from "./SelectedTrain.tsx";
import { MINUTE, T0, testDetail } from "./test-detail.ts";

const KEY = 25714801;
const ID = "6f1c2a7e-6c3b-5d55-9a43-2f6b8e0c1d11";
const NOW = T0 + 30 * MINUTE;

const INFO: LiveSelectionInfo = {
  key: KEY,
  line: "12",
  trainNumber: 597,
  category: "hsr",
  foreign: false,
  realtime: true,
  delaySeconds: 360,
  dataTimeMs: NOW,
  speedMps: null,
};

const STATUS: DataStatus = {
  state: "live",
  dataTimeMs: NOW,
  trips: 10,
  realtime: 8,
  untracked: 0,
  counts: { hsr: 1, ld: 0, night: 0, rfast: 0, reg: 0, sbahn: 0, foreign: 0 },
  error: undefined,
};

function detail(over: Partial<TrainDetail> = {}): TrainDetail {
  return testDetail({
    tripInstanceId: ID,
    frameKey: KEY,
    productName: "ICE",
    line: "12",
    trainNumber: "597",
    ...over,
  });
}

interface Api {
  lookup: "found" | "none" | "down";
  detail: TrainDetail;
  readonly calls: string[];
}

function serve(api: Api) {
  const fetch = vi.fn(async (input: string) => {
    api.calls.push(input);
    if (input.startsWith("/api/v1/live/keys/")) {
      if (api.lookup === "none") return new Response("", { status: 404 });
      if (api.lookup === "down") throw new TypeError("offline");
      return new Response(JSON.stringify({ tripInstanceId: ID }), { status: 200 });
    }
    return new Response(JSON.stringify(api.detail), {
      status: 200,
      headers: { "content-type": "application/json", etag: '"1"' },
    });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

function select(id: string, extra: Partial<ReturnType<typeof initialState>> = {}) {
  useAppStore.setState({
    ...initialState(),
    selectedId: id,
    liveSelection: INFO,
    selectedDrawn: true,
    status: STATUS,
    ...extra,
  });
}

function renderCard(phone = false) {
  return render(
    <TooltipProvider>
      <SelectedTrain phone={phone} />
    </TooltipProvider>,
  );
}

function renderShell() {
  return render(
    <TooltipProvider>
      <DesktopShell onZoom={() => undefined} />
    </TooltipProvider>,
  );
}

vi.setConfig({ testTimeout: 15_000 });

boundForPanels();

let api: Api;
beforeAll(async () => {
  await import("./card/LiveTrainCard.tsx");
  await import("./PickedTrainCard.tsx");
});
beforeEach(() => {
  clearTripCache();
  api = { lookup: "found", detail: detail(), calls: [] };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("SelectedTrain for a train of our frames, with the detail", () => {
  it("looks the trip up by its key, shows a loading card, then the product and number from the detail", async () => {
    serve(api);
    select(`live:${KEY}`);
    renderCard();

    expect(screen.getByRole("status").textContent).toBe("Loading train");
    expect(await screen.findByRole("heading", { name: "ICE 597" }, { timeout: 5000 })).toBeTruthy();
    expect(api.calls[0]).toBe(`/api/v1/live/keys/${KEY}`);
    expect(api.calls[1]).toBe(`/api/v1/trains/${ID}`);
  });

  it("shows the destination, the next stop with its delay and the three actions", async () => {
    serve(api);
    select(`live:${KEY}`);
    renderCard();

    await screen.findByRole("heading", { name: "ICE 597" }, { timeout: 5000 });
    expect(screen.getByText("To Hannover Hbf")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Follow" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Route" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Share" })).toBeTruthy();
  });

  it("never titles a train without a product with a bare number", async () => {
    api.detail = detail({ productName: null, line: "12" });
    serve(api);
    select(`live:${KEY}`);
    renderCard();

    expect(
      await screen.findByRole("heading", { name: "Train 597" }, { timeout: 5000 }),
    ).toBeTruthy();
    expect(screen.getByText("Line 12")).toBeTruthy();
  });

  it("follows the camera on the train from the Follow button and says so", async () => {
    serve(api);
    select(`live:${KEY}`);
    renderCard();

    const follow = await screen.findByRole("button", { name: "Follow" }, { timeout: 5000 });
    expect(follow.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(follow);
    expect(useAppStore.getState().following).toBe(true);
    expect(screen.getByRole("button", { name: "Follow" }).getAttribute("aria-pressed")).toBe(
      "true",
    );

    useAppStore.getState().setFollowing(false);
    expect(await screen.findByRole("button", { name: "Follow" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Follow" }).getAttribute("aria-pressed")).toBe(
      "false",
    );
  });

  it("asks the map for the route ahead from the Route button", async () => {
    serve(api);
    select(`live:${KEY}`);
    renderCard();

    fireEvent.click(await screen.findByRole("button", { name: "Route" }, { timeout: 5000 }));
    fireEvent.click(screen.getByRole("button", { name: "Route" }));

    expect(useAppStore.getState().routeRequests).toBe(2);
  });

  it("shares a link that holds the trip instance and keeps the other parameters", async () => {
    serve(api);
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    select(`live:${KEY}`);
    renderCard();

    fireEvent.click(await screen.findByRole("button", { name: "Share" }, { timeout: 5000 }));
    await screen.findAllByText("Link copied");

    const url = new URL((writeText.mock.calls[0] as unknown as [string])[0]);
    expect(url.searchParams.get("train")).toBe(ID);
  });
});

describe("SelectedTrain and the map's view of the train", () => {
  it("hides Follow and Route for a train the map does not draw, keeps Share and says why", async () => {
    serve(api);
    select(`live:${KEY}`, { selectedDrawn: false });
    renderCard();

    await screen.findByRole("heading", { name: "ICE 597" });
    expect(screen.queryByRole("button", { name: "Follow" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Route" })).toBeNull();
    expect(screen.getByRole("button", { name: "Share" })).toBeTruthy();
    expect(screen.getByText(/This train is not on the map/)).toBeTruthy();
    expect(screen.queryByText("How is the position found?")).toBeNull();
  });

  it.each([false, true])(
    "writes the reason as one muted line under the actions, not in the head, and names no buttons (phone %s)",
    async (phone) => {
      serve(api);
      select(`live:${KEY}`, { selectedDrawn: false });
      renderCard(phone);

      await screen.findByRole("heading", { name: "ICE 597" });
      const sentence = screen.getByText(/This train is not on the map/);
      const note = sentence.closest("[data-slot=card-off-map]");
      expect(sentence.closest("header")).toBeNull();
      expect(note?.className).toContain("type-caption");
      expect(note?.className).toContain("text-ink-muted");
      expect(note?.previousElementSibling?.getAttribute("data-slot")).toBe("card-actions");
      expect(note?.textContent).not.toMatch(/Follow|Route|Realtime data|Timetable from|Data from/);
      expect(document.querySelectorAll("[data-slot=card-off-map]")).toHaveLength(1);
    },
  );

  it("offers nothing on the map until the worker has said whether the train is drawn", async () => {
    serve(api);
    select(`live:${KEY}`, { selectedDrawn: null });
    renderCard();

    await screen.findByRole("heading", { name: "ICE 597" });
    expect(screen.queryByRole("button", { name: "Follow" })).toBeNull();
    expect(screen.queryByText(/not on the map/)).toBeNull();
  });

  it("brings the actions back when the train becomes drawn", async () => {
    serve(api);
    select(`live:${KEY}`, { selectedDrawn: false });
    renderCard();
    await screen.findByRole("heading", { name: "ICE 597" });

    act(() => useAppStore.getState().setSelectedDrawn(true, KEY));

    expect(await screen.findByRole("button", { name: "Follow" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Route" })).toBeTruthy();
    expect(screen.queryByText(/This train is not on the map/)).toBeNull();
  });

  it("counts the minutes to the next stop with the engine clock, not the device clock", async () => {
    serve(api);
    select(`live:${KEY}`, { status: { ...STATUS, dataTimeMs: NOW } });
    renderCard();

    await screen.findByRole("heading", { name: "ICE 597" });
    expect(screen.getByText("About 16 min to the next stop")).toBeTruthy();
  });

  it("floors the minutes at less than a minute when the engine clock is past the arrival", async () => {
    serve(api);
    select(`live:${KEY}`, { status: { ...STATUS, dataTimeMs: T0 + 46 * MINUTE + 30_000 } });
    renderCard();

    await screen.findByRole("heading", { name: "ICE 597" });
    expect(screen.getByText("Less than a minute to the next stop")).toBeTruthy();
  });
});

describe("SelectedTrain and the live time line", () => {
  it("forgets which trip a frame key stood for when the time line restarts", async () => {
    serve(api);
    select(`live:${KEY}`, { status: { ...STATUS, timelineEpoch: 0 } });
    renderCard();
    await screen.findByRole("heading", { name: "ICE 597" });
    const fetch = vi.fn(async () => new Response("", { status: 404 }));
    expect(renderHook(() => useTripOfKey(KEY, { fetch })).result.current.status).toBe("ready");

    act(() => useAppStore.getState().setStatus({ ...STATUS, timelineEpoch: 1 }));

    expect(renderHook(() => useTripOfKey(KEY, { fetch })).result.current.status).toBe("loading");
  });
});

describe("SelectedTrain at start-up", () => {
  it("keeps the trip of a shared link when the first status brings the time line epoch", async () => {
    serve(api);
    select(ID);
    renderShell();
    await screen.findByRole("heading", { name: "ICE 597" });
    await vi.waitFor(() => expect(useAppStore.getState().selectedId).toBe(`live:${KEY}`));

    act(() => useAppStore.getState().setStatus({ ...STATUS, timelineEpoch: 0 }));
    act(() =>
      useAppStore.getState().setStatus({ ...STATUS, timelineEpoch: 0, dataTimeMs: NOW + 15_000 }),
    );

    expect(useAppStore.getState().selectedId).toBe(`live:${KEY}`);
    expect(screen.getByRole("heading", { name: "ICE 597" })).toBeTruthy();
  });
});

describe("SelectedTrain for a train of our frames, without the detail", () => {
  it("shows what the frame knows and says the stops are not available when the key is unknown", async () => {
    api.lookup = "none";
    serve(api);
    select(`live:${KEY}`);
    renderCard();

    expect(await screen.findByText(/Stops and platforms are not available right now/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Train 597" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Route" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Follow" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
  });

  it("upgrades to the detail card when a later lookup finds the train", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    api.lookup = "none";
    serve(api);
    select(`live:${KEY}`);
    renderCard();
    await vi.waitFor(() =>
      expect(screen.getByText(/Stops and platforms are not available/)).toBeTruthy(),
    );

    api.lookup = "found";
    await vi.advanceTimersByTimeAsync(5000);
    vi.useRealTimers();

    expect(await screen.findByRole("heading", { name: "ICE 597" }, { timeout: 5000 })).toBeTruthy();
  });
});

describe("SelectedTrain for a train of our frames whose detail is missing", () => {
  it.each([404, 503])(
    "shows the frame card and says the stops are not available when the detail answers %i",
    async (status) => {
      const fetch = vi.fn(async (input: string) =>
        input.startsWith("/api/v1/live/keys/")
          ? new Response(JSON.stringify({ tripInstanceId: ID }), { status: 200 })
          : new Response("", { status }),
      );
      vi.stubGlobal("fetch", fetch);
      select(`live:${KEY}`);
      renderCard();

      expect(
        await screen.findByText(/Stops and platforms are not available right now/),
      ).toBeTruthy();
      expect(screen.getByRole("heading", { name: "Train 597" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Route" })).toBeTruthy();
    },
  );

  it("shows the detail card again when a later refresh finds the detail", async () => {
    let found = false;
    const fetch = vi.fn(async (input: string) => {
      if (input.startsWith("/api/v1/live/keys/")) {
        return new Response(JSON.stringify({ tripInstanceId: ID }), { status: 200 });
      }
      return found
        ? new Response(JSON.stringify(detail()), { status: 200, headers: { etag: '"1"' } })
        : new Response("", { status: 404 });
    });
    vi.stubGlobal("fetch", fetch);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    select(`live:${KEY}`);
    renderCard();
    await vi.waitFor(() =>
      expect(screen.getByText(/Stops and platforms are not available/)).toBeTruthy(),
    );
    found = true;
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();
    expect(await screen.findByRole("heading", { name: "ICE 597" })).toBeTruthy();
  });
});

describe("SelectedTrain stand-in during the detail retries", () => {
  it("keeps the frame card on screen while each retry is waiting for its answer", async () => {
    const standInAtRequest: boolean[] = [];
    const fetch = vi.fn(async (input: string) => {
      if (input.startsWith("/api/v1/live/keys/")) {
        return new Response(JSON.stringify({ tripInstanceId: ID }), { status: 200 });
      }
      standInAtRequest.push(screen.queryByText(/Stops and platforms are not available/) !== null);
      return new Response("", { status: 404 });
    });
    vi.stubGlobal("fetch", fetch);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    select(`live:${KEY}`);
    renderCard();
    await vi.waitFor(() => expect(standInAtRequest).toHaveLength(1));
    for (let second = 0; second < 90; second++) {
      await vi.advanceTimersByTimeAsync(1_000);
    }

    expect(standInAtRequest.length).toBeGreaterThanOrEqual(4);
    expect(standInAtRequest.slice(1).every(Boolean)).toBe(true);
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("SelectedTrain opened from a shared link", () => {
  it("selects the train on the map by the key its detail names, without loading the card twice", async () => {
    serve(api);
    select(ID, { liveSelection: null });
    renderShell();

    const heading = await screen.findByRole("heading", { name: "ICE 597" }, { timeout: 5000 });
    await vi.waitFor(() => expect(useAppStore.getState().selectedId).toBe(`live:${KEY}`));

    expect(screen.getByRole("heading", { name: "ICE 597" })).toBe(heading);
    expect(api.calls.filter((call) => /^\/api\/v1\/trains\/[^/]+$/.test(call))).toHaveLength(1);
    expect(api.calls.some((call) => call.startsWith("/api/v1/live/keys/"))).toBe(false);
  });

  it("stays a card without a map selection for a train the frames do not hold", async () => {
    api.detail = detail({ frameKey: null });
    serve(api);
    select(ID, { liveSelection: null });
    renderCard();

    expect(await screen.findByRole("heading", { name: "ICE 597" }, { timeout: 5000 })).toBeTruthy();
    expect(useAppStore.getState().selectedId).toBe(ID);
    expect(screen.queryByRole("button", { name: "Follow" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Route" })).toBeNull();
    expect(screen.getByRole("button", { name: "Share" })).toBeTruthy();
  });
});

describe("SelectedTrain in a playback", () => {
  const START = Math.floor(NOW / 3_600_000) * 3600;
  const REVISION = "93df695e20fa";
  const HOUR_KEY = 27338401;
  const keysBase = `/playback/v1/w/${START}/${REVISION}`;

  interface Playback {
    keys: "found" | "none";
    recorded: "found" | "none";
  }

  function servePlayback(playback: Playback) {
    const fetch = vi.fn(async (input: string) => {
      api.calls.push(input);
      if (input.startsWith("/playback/v1/")) {
        if (playback.keys === "none") return new Response("{}", { status: 404 });
        return new Response(JSON.stringify({ data: { key: HOUR_KEY, tripInstanceId: ID } }), {
          status: 200,
        });
      }
      const at = new URL(input, "http://x").searchParams.get("at");
      if (input.startsWith("/api/v1/trains/") && at !== null) {
        if (playback.recorded === "none") return new Response("{}", { status: 404 });
        const base = detail();
        const recorded = { ...base, asOf: at, provenance: { ...base.provenance, recorded: true } };
        return new Response(JSON.stringify(recorded), { status: 200 });
      }
      return new Response("", { status: 500 });
    });
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  function playing(revision: string | null = REVISION) {
    usePlaybackStore.setState({
      state: {
        phase: "playing",
        playing: true,
        position: NOW / 1000,
        speed: 1,
        windowStart: START,
        windowEnd: START + 3600,
        windowRevision: revision,
        error: null,
        notice: null,
      },
    });
  }

  const todayDetailAsked = () =>
    api.calls.some((call) => call.startsWith("/api/v1/trains/") && !call.includes("?at="));

  const detailCalls = () => api.calls.filter((call) => !call.includes("/notices"));

  beforeEach(() => {
    clearPlaybackKeys();
  });

  afterEach(() => {
    usePlaybackStore.setState({ state: null });
  });

  it("shows what the frames of that moment knew when the hour was rendered without its keys", async () => {
    servePlayback({ keys: "none", recorded: "found" });
    select(`live:${HOUR_KEY}`);
    playing();
    renderCard();

    expect(await screen.findByRole("heading", { name: "Train 597" })).toBeTruthy();
    expect(
      screen.getByText(/Playback shows the train as the frames of that moment knew it/),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Route" })).toBeTruthy();
    expect(api.calls).toEqual([`${keysBase}/keys/${HOUR_KEY}`]);
  });

  it("asks for no detail of today while a moment in the address still starts its playback", async () => {
    servePlayback({ keys: "found", recorded: "found" });
    window.history.replaceState(null, "", "/?at=2026-11-13T11:20:00Z");
    select(ID, { liveSelection: null });
    renderCard();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(screen.getByRole("status").textContent).toBe("Loading train");
    expect(api.calls).toEqual([]);
    expect(useAppStore.getState().selectedId).toBe(ID);
    window.history.replaceState(null, "", "/");
  });

  it("asks nothing while the playback has not named the revision of its hour", async () => {
    servePlayback({ keys: "found", recorded: "found" });
    select(`live:${HOUR_KEY}`);
    playing(null);
    renderCard();

    expect(await screen.findByRole("heading", { name: "Train 597" })).toBeTruthy();
    expect(api.calls).toEqual([]);
  });

  it("opens the full card of a train of the frames as recorded at the instant, with Follow and Route", async () => {
    servePlayback({ keys: "found", recorded: "found" });
    select(`live:${HOUR_KEY}`, { profileOn: true });
    playing();
    renderCard();

    expect(await screen.findByRole("heading", { name: "ICE 597" }, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByText(/As recorded at/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Follow" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Route" })).toBeTruthy();
    expect(detailCalls()).toEqual([
      `${keysBase}/keys/${HOUR_KEY}`,
      `/api/v1/trains/${ID}?at=${encodeURIComponent(new Date(Math.floor(NOW / 1000) * 1000).toISOString())}`,
    ]);
    expect(todayDetailAsked()).toBe(false);
  });

  it("moves a train picked from the list to its key in that hour, so the map selects the same train", async () => {
    servePlayback({ keys: "found", recorded: "found" });
    select(ID, { liveSelection: null });
    playing();
    renderCard();

    await vi.waitFor(() => expect(useAppStore.getState().selectedId).toBe(`live:${HOUR_KEY}`));
    expect(api.calls[0]).toBe(`${keysBase}/trips/${ID}`);
    expect(todayDetailAsked()).toBe(false);
  });

  it("shows a train the hour does not draw with its recorded card, saying it is not on the map", async () => {
    servePlayback({ keys: "none", recorded: "found" });
    select(ID, { liveSelection: null, selectedDrawn: null });
    playing();
    renderCard();

    expect(await screen.findByText("This train is not on the map at this time.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "ICE 597" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Follow" })).toBeNull();
    expect(useAppStore.getState().profile).toBeNull();
    expect(todayDetailAsked()).toBe(false);
  });

  it("keeps the list's row of a picked train when the history holds no detail of it, never as not running", async () => {
    servePlayback({ keys: "none", recorded: "none" });
    notePickedTrain(
      {
        train: {
          tripInstanceId: ID,
          serviceDate: "2026-11-13",
          title: "ICE 6",
          productName: "ICE",
          line: "20",
          trainNumber: "6",
          category: "hsr",
          foreign: false,
          operator: { id: "db-fernverkehr-ag", name: "DB Fernverkehr" },
          lineId: "20.db-fernverkehr-ag",
        },
        origin: { stopPlaceId: "7d062e86-a7af-5199-98c3-b2b62cd9b516", name: "Basel SBB" },
        destination: { stopPlaceId: "efa75307-7081-52d9-90a7-49ccda1ff516", name: "Hamburg Hbf" },
        scheduledDeparture: "2026-11-13T09:46:00.000Z",
        scheduledArrival: "2026-11-13T16:29:00.000Z",
        delaySeconds: 0,
        next: {
          stopPlaceId: "07a60f1f-6304-5fdb-adcf-6e9f9f9e188a",
          name: "Karlsruhe Hbf",
          arrival: "2026-11-13T11:31:00.000Z",
        },
        onMap: true,
      },
      Date.parse("2026-11-13T11:00:00.000Z"),
    );
    select(ID, { liveSelection: null, selectedDrawn: null, selectionEnded: true });
    playing();
    renderCard();

    expect(await screen.findByRole("heading", { name: "ICE 6" })).toBeTruthy();
    expect(screen.getByText(/Hamburg Hbf/)).toBeTruthy();
    expect(screen.getByText(/Karlsruhe Hbf/)).toBeTruthy();
    expect(screen.queryByText(/does not run/)).toBeNull();
    expect(todayDetailAsked()).toBe(false);
  });

  it("says in one line why a train picked elsewhere has no card in a playback, with the way out", async () => {
    servePlayback({ keys: "none", recorded: "none" });
    select("0b7d3c1e-1111-5222-8333-944455556666", { liveSelection: null });
    playing();
    renderCard();

    expect(await screen.findByText(/Pick it on the map/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close train card" })).toBeTruthy();
  });
});
