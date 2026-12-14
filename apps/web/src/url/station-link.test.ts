import type { SearchStation } from "@gerlines/schema/search";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useReachStore } from "../reach/store.ts";
import { fetchStation as clientFetchStation, type StationFetch } from "../search/search-client.ts";
import { resetPlaceStore, usePlaceStore } from "../state/place-store.ts";
import { initialState, useAppStore } from "../state/store.ts";
import { type ApplyStores, applyView, loadStation } from "./apply-view.ts";
import { storeTarget } from "./store-target.ts";
import { EMPTY_VIEW } from "./url-state.ts";
import { startUrlSync, type UrlSync } from "./url-sync.ts";

const STATION = "4eda9b92-2ddf-5610-b59b-ed665a8b2610";
const KOELN: SearchStation = {
  kind: "station",
  id: STATION,
  name: "Köln Hbf",
  lon: 6.958729,
  lat: 50.94303,
  eva: 8000207,
  dhid: "de:05315:11201",
  lines: ["RE1"],
  trainsToday: 1207,
};

function browserLike(initial: string) {
  const location = { pathname: "/", search: initial, hash: "" };
  const entries = [initial];
  let index = 0;
  let pop: () => void = () => undefined;
  const history = {
    pushState: vi.fn((_data: unknown, _unused: string, url: string) => {
      location.search = url.slice(1);
      entries.splice(index + 1, entries.length, location.search);
      index += 1;
    }),
    replaceState: vi.fn((_data: unknown, _unused: string, url: string) => {
      location.search = url.slice(1);
      entries[index] = location.search;
    }),
  };
  return {
    location,
    history,
    entries,
    index: () => index,
    addPopListener: (listener: () => void) => {
      pop = listener;
      return () => undefined;
    },
    back() {
      index -= 1;
      location.search = entries[index] ?? "";
      pop();
    },
    forward() {
      index += 1;
      location.search = entries[index] ?? "";
      pop();
    },
  };
}

let running: UrlSync | undefined;

function start(
  initial: string,
  answers: StationFetch[],
  over: Partial<Pick<ApplyStores, "fetchStation" | "fetch" | "reach">> = {},
) {
  const browser = browserLike(initial);
  const fetchStation = vi.fn(
    over.fetchStation ?? (async () => answers.shift() ?? { kind: "error" as const }),
  );
  const stores: ApplyStores = {
    app: () => useAppStore.getState(),
    place: () => usePlaceStore.getState(),
    knownTrainOfKey: () => null,
    ...(over.reach ? { reach: over.reach } : {}),
    fetchStation,
    fetch: over.fetch ?? vi.fn(),
  };
  running = startUrlSync(
    {
      location: browser.location,
      history: browser.history,
      addPopListener: browser.addPopListener,
      trainOfKey: async () => null,
      setTimer: () => () => undefined,
    },
    storeTarget((view, cause) => applyView(view, cause, stores)),
  );
  return { browser, stores, fetchStation };
}

const settle = () => vi.waitFor(() => undefined).then(() => new Promise((r) => setTimeout(r, 0)));

beforeEach(() => {
  useAppStore.setState(initialState());
  resetPlaceStore();
  useReachStore.getState().close();
});
afterEach(() => running?.stop());

describe("a station link that fails to load", () => {
  it("keeps the address and the history when the station cannot be loaded, and Back leaves", async () => {
    const page = start("", [{ kind: "error" }, { kind: "error" }]);
    usePlaceStore.getState().selectStation({ ...KOELN });
    await settle();
    expect(page.browser.entries).toEqual(["", `?station=${STATION}`]);
    usePlaceStore.getState().selectStation(null);
    await settle();
    expect(page.browser.entries).toHaveLength(3);
    page.browser.back();
    await settle();
    expect(usePlaceStore.getState().missingStation).toEqual({ id: STATION, reason: "error" });
    expect(page.browser.entries).toHaveLength(3);
    expect(page.browser.index()).toBe(1);
    page.browser.back();
    await settle();
    expect(page.browser.index()).toBe(0);
    expect(usePlaceStore.getState().missingStation).toBeNull();
    page.browser.forward();
    await settle();
    expect(page.browser.entries).toEqual(["", `?station=${STATION}`, ""]);
    expect(page.browser.history.pushState).toHaveBeenCalledTimes(2);
  });

  it("shows a station that does not exist as not found and drops it from the address by replace", async () => {
    const page = start(`?lang=de&station=${STATION}`, [{ kind: "not-found" }]);
    await settle();
    expect(usePlaceStore.getState().missingStation).toEqual({ id: STATION, reason: "not-found" });
    expect(page.browser.entries).toEqual(["?lang=de"]);
    expect(page.browser.history.pushState).not.toHaveBeenCalled();
  });

  it("shows a station id it cannot read as not found, without asking, and drops it from the address", async () => {
    const page = start("?lang=de&station=x", []);
    await settle();
    expect(usePlaceStore.getState().missingStation).toEqual({ id: "x", reason: "not-found" });
    expect(page.fetchStation).not.toHaveBeenCalled();
    expect(page.browser.entries).toEqual(["?lang=de"]);
    expect(page.browser.history.pushState).not.toHaveBeenCalled();
  });

  it("keeps the not found card of an unreadable station when the sync starts again on the cleaned address", async () => {
    start("?station=x", []);
    running?.stop();
    const again = start("", []);
    await settle();
    expect(usePlaceStore.getState().missingStation).toEqual({ id: "x", reason: "not-found" });
    applyView(EMPTY_VIEW, "pop", again.stores);
    expect(usePlaceStore.getState().missingStation).toBeNull();
  });

  it("loads the station on Try again, and flies there only for a link", async () => {
    const page = start(`?station=${STATION}`, [{ kind: "error" }, { kind: "ok", station: KOELN }]);
    await settle();
    expect(usePlaceStore.getState().missingStation?.reason).toBe("error");
    expect(usePlaceStore.getState().camera).toBeNull();
    loadStation(STATION, { fly: true }, page.stores);
    expect(usePlaceStore.getState().missingStation?.id).toBe(STATION);
    await settle();
    expect(usePlaceStore.getState().station?.name).toBe("Köln Hbf");
    expect(usePlaceStore.getState().missingStation).toBeNull();
    expect(usePlaceStore.getState().camera?.target.kind).toBe("point");
    expect(page.browser.entries).toEqual([`?station=${STATION}`]);
    expect(page.fetchStation).toHaveBeenCalledTimes(2);
  });
});

describe("a link to a stop place the API counts as part of another station", () => {
  const FOLDED = "a878f8be-d28e-5569-9188-adeb735afdd3";
  const DUISBURG: SearchStation = {
    kind: "station",
    id: "2c655c84-84e4-5088-b0f2-a0c4e391ae0e",
    name: "Duisburg Hbf",
    lon: 6.774528,
    lat: 51.430453,
    eva: 8000086,
    dhid: "de:05112:16032",
    lines: ["RE1"],
    trainsToday: 637,
  };

  it("opens the station the API answers and puts its id in the address in place", async () => {
    const fetch = vi.fn(async (url: string) =>
      url === `/api/v1/stations/${FOLDED}`
        ? new Response(JSON.stringify(DUISBURG), { status: 200 })
        : new Response("{}", { status: 404 }),
    );
    const page = start(`?station=${FOLDED}`, [], { fetchStation: clientFetchStation, fetch });
    await vi.waitFor(() => expect(usePlaceStore.getState().station?.id).toBe(DUISBURG.id));
    await settle();
    expect(page.fetchStation).toHaveBeenCalledWith(
      FOLDED,
      expect.objectContaining({ followRedirect: true }),
    );
    expect(usePlaceStore.getState().missingStation).toBeNull();
    expect(page.browser.entries).toEqual([`?station=${DUISBURG.id}`]);
    expect(page.browser.history.pushState).not.toHaveBeenCalled();
  });

  it("keeps the reach of the link under the station the API answers", async () => {
    const fetch = vi.fn(async (url: string) =>
      url === `/api/v1/stations/${FOLDED}`
        ? new Response(JSON.stringify(DUISBURG), { status: 200 })
        : new Response("{}", { status: 404 }),
    );
    const page = start(`?station=${FOLDED}&reach=30`, [], {
      fetchStation: clientFetchStation,
      fetch,
      reach: () => useReachStore.getState(),
    });
    await vi.waitFor(() => expect(usePlaceStore.getState().station?.id).toBe(DUISBURG.id));
    await settle();
    expect(useReachStore.getState()).toMatchObject({ stationId: DUISBURG.id, minutes: 30 });
    expect(page.browser.entries).toEqual([`?station=${DUISBURG.id}&reach=30`]);
    expect(page.browser.history.pushState).not.toHaveBeenCalled();
  });
});
