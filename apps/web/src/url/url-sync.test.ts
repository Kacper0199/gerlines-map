import { describe, expect, it, vi } from "vitest";
import { createStepGate, type HistoryMode } from "./history-step.ts";
import { EMPTY_VIEW, parseCamera, parseUrlView, type UrlView, writeUrlView } from "./url-state.ts";
import { type SelectionSnapshot, startUrlSync } from "./url-sync.ts";

const TRAIN = "0b6c1c58-9d43-5a51-8f43-6a2f0c1d2e3f";
const OTHER_TRAIN = "1b6c1c58-9d43-5a51-8f43-6a2f0c1d2e3f";
const STATION = "4eda9b92-2ddf-5610-b59b-ed665a8b2610";

describe("url state", () => {
  it("reads train, station, Land and camera, ignoring malformed values", () => {
    expect(parseUrlView(`?train=${TRAIN.toUpperCase()}&land=de-by&map=9.5,50.94,6.96`)).toEqual({
      train: TRAIN,
      station: null,
      land: "DE-BY",
      camera: { zoom: 9.5, lat: 50.94, lon: 6.96 },
    });
    expect(parseUrlView("?train=koeln&station=x&land=DE-XX&map=99,1,1")).toEqual(EMPTY_VIEW);
    expect(parseUrlView(`?station=${STATION}`).station).toBe(STATION);
    expect(parseCamera("7,51,abc")).toBeNull();
    expect(parseCamera("7,51")).toBeNull();
  });

  it("names one selection only: a train wins over a station", () => {
    expect(parseUrlView(`?train=${TRAIN}&station=${STATION}`)).toMatchObject({
      train: TRAIN,
      station: null,
    });
  });

  it("writes the view and keeps the visit settings in place", () => {
    const view: UrlView = {
      train: null,
      station: STATION,
      land: null,
      camera: { zoom: 13, lat: 50.943, lon: 6.9587 },
    };
    expect(writeUrlView("?lang=pl&theme=light&train=old", view)).toBe(
      `?lang=pl&theme=light&station=${STATION}&map=13.00,50.94300,6.95870`,
    );
    expect(writeUrlView(`?train=${TRAIN}`, EMPTY_VIEW)).toBe("");
  });
});

describe("the reach in the address", () => {
  it("goes with its station, in whole steps, and leaves with it", () => {
    const view = parseUrlView(`?station=${STATION}&reach=173`);
    expect(view.reach).toBe(180);
    expect(writeUrlView("?theme=dark", view)).toBe(`?theme=dark&station=${STATION}&reach=180`);
    expect(writeUrlView(`?station=${STATION}&reach=180`, EMPTY_VIEW)).toBe("");
    expect(parseUrlView("?reach=180")).toEqual(EMPTY_VIEW);
    expect(parseUrlView(`?station=${STATION}&reach=far`).reach).toBeUndefined();
    expect(parseUrlView(`?station=${STATION}&reach=999`).reach).toBe(360);
  });

  it("is an entry when it opens, and replaces the entry once the slider rests", async () => {
    const page = harness("");
    await page.select({ stationId: STATION });
    await page.select({ reach: 180 });
    expect(page.location.search).toBe(`?station=${STATION}&reach=180`);
    expect(page.history.pushState).toHaveBeenCalledTimes(2);
    await page.select({ reach: 240 });
    await page.select({ reach: 300 });
    expect(page.timers).toHaveLength(1);
    page.timers[0]?.();
    expect(page.location.search).toBe(`?station=${STATION}&reach=300`);
    expect(page.history.pushState).toHaveBeenCalledTimes(2);
    page.back();
    expect(page.applied.at(-1)?.view.reach).toBeUndefined();
  });
});

function harness(
  initial: string,
  trainOfKey: (key: number) => Promise<string | null> = vi.fn(async (_key: number) => TRAIN),
  applyAs: (view: UrlView) => Partial<SelectionSnapshot> = (view) => ({
    selectedId: view.train,
    stationId: view.station,
    land: view.land,
  }),
  step?: (mode: HistoryMode) => HistoryMode,
) {
  const location = { pathname: "/", search: initial, hash: "" };
  const entries = [initial];
  let index = 0;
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
  let snapshot: SelectionSnapshot = {
    selectedId: null,
    stationId: null,
    missingStationId: null,
    land: null,
  };
  const listeners = new Set<() => void>();
  let pop: () => void = () => undefined;
  const applied: { view: UrlView; cause: string }[] = [];
  const timers: (() => void)[] = [];
  const sync = startUrlSync(
    {
      location,
      history,
      addPopListener: (listener) => {
        pop = listener;
        return () => undefined;
      },
      trainOfKey,
      setTimer: (callback) => {
        timers.push(callback);
        return () => timers.splice(timers.indexOf(callback), 1);
      },
      ...(step === undefined ? {} : { step }),
    },
    {
      snapshot: () => snapshot,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      apply: (view, cause) => {
        applied.push({ view, cause });
        snapshot = { ...snapshot, ...applyAs(view) };
        for (const listener of listeners) listener();
      },
    },
  );
  return {
    location,
    history,
    entries,
    index: () => index,
    applied,
    sync,
    timers,
    select: async (next: Partial<SelectionSnapshot>) => {
      snapshot = { ...snapshot, ...next };
      for (const listener of listeners) listener();
      await vi.waitFor(() => undefined);
      await Promise.resolve();
    },
    back: () => {
      index -= 1;
      location.search = entries[index] ?? "";
      pop();
    },
  };
}

describe("startUrlSync", () => {
  it("claims the step of a click at once, also when the train of a map key is looked up later", async () => {
    let found: (train: string) => void = () => undefined;
    const lookup = () =>
      new Promise<string | null>((resolve) => {
        found = resolve;
      });
    const step = createStepGate(() => undefined);
    const page = harness("", lookup, undefined, step);
    void page.select({ selectedId: "live:5" });
    expect(step("pushState")).toBe("replaceState");
    found(TRAIN);
    await vi.waitFor(() => expect(page.history.pushState).toHaveBeenCalledTimes(1));
    expect(page.location.search).toContain(`train=${TRAIN}`);
  });

  it("applies the address on load", () => {
    const page = harness(`?train=${TRAIN}&map=8,50,8`);
    expect(page.applied).toEqual([
      {
        view: expect.objectContaining({ train: TRAIN, camera: { zoom: 8, lat: 50, lon: 8 } }),
        cause: "load",
      },
    ]);
    expect(page.history.pushState).not.toHaveBeenCalled();
  });

  it("drops what the address names but cannot read by replacing the entry, and keeps the rest", () => {
    const page = harness("?lang=pl&train=not-a-train&land=XX&map=99,1,1&at=garbage&replay=1");
    expect(page.location.search).toBe("?lang=pl&replay=1");
    expect(page.history.pushState).not.toHaveBeenCalled();
    expect(page.history.replaceState).toHaveBeenCalledTimes(1);
    expect(page.applied).toEqual([{ view: EMPTY_VIEW, cause: "load" }]);
  });

  it("drops a line it cannot read, malformed or over-long, and keeps a readable one", () => {
    for (const line of ["%25%25%25", "Not A Line", `re1.${"b".repeat(200)}`]) {
      const page = harness(`?lang=pl&line=${line}&replay=1`);
      expect(page.location.search).toBe("?lang=pl&replay=1");
    }
    const readable = harness("?lang=pl&line=re99.beispielbahn");
    expect(readable.history.replaceState).not.toHaveBeenCalled();
  });

  it("leaves a readable address untouched on load", () => {
    const page = harness(`?lang=pl&at=2026-11-13T16:00:00Z&station=${STATION}&reach=60&land=DE-BY`);
    expect(page.history.replaceState).not.toHaveBeenCalled();
  });

  it("cleans an entry Back returns to the same way", async () => {
    const page = harness("");
    await page.select({ stationId: STATION });
    page.entries[0] = "?lang=de&station=nope";
    page.back();
    expect(page.location.search).toBe("?lang=de");
    expect(page.entries).toEqual(["?lang=de", `?station=${STATION}`]);
  });

  it("pushes a new entry per selection, and Back hands the earlier one back", async () => {
    const page = harness("?lang=de");
    await page.select({ selectedId: TRAIN });
    expect(page.location.search).toBe(`?lang=de&train=${TRAIN}`);
    await page.select({ selectedId: null, stationId: STATION });
    expect(page.location.search).toBe(`?lang=de&station=${STATION}`);
    expect(page.history.pushState).toHaveBeenCalledTimes(2);
    page.back();
    expect(page.applied.at(-1)).toEqual({
      view: expect.objectContaining({ train: TRAIN, station: null }),
      cause: "pop",
    });
  });

  it("does not push when the selection already is the address (after Back, or a link)", async () => {
    const page = harness(`?train=${TRAIN}`);
    await page.select({ selectedId: TRAIN });
    expect(page.history.pushState).not.toHaveBeenCalled();
  });

  it("writes a train picked on the map by its trip instance, and keeps it when its frame key replaces it", async () => {
    const trainOfKey = vi.fn(async (key: number) => (key === 42 ? OTHER_TRAIN : TRAIN));
    const page = harness("", trainOfKey);
    await page.select({ selectedId: "live:42" });
    await vi.waitFor(() => expect(page.location.search).toBe(`?train=${OTHER_TRAIN}`));
    await page.select({ selectedId: OTHER_TRAIN });
    await page.select({ selectedId: "live:42" });
    expect(page.history.pushState).toHaveBeenCalledTimes(1);
  });

  it("drops a key lookup that a newer selection overtook", async () => {
    let resolve: (value: string) => void = () => undefined;
    const trainOfKey = vi.fn(() => new Promise<string>((done) => (resolve = done)));
    const page = harness("", trainOfKey);
    void page.select({ selectedId: "live:7" });
    await page.select({ selectedId: null, stationId: STATION });
    resolve(TRAIN);
    await Promise.resolve();
    expect(page.location.search).toBe(`?station=${STATION}`);
  });

  it("replaces the current entry with the camera once the map rests", () => {
    const page = harness(`?train=${TRAIN}`);
    page.sync.cameraMoved({ zoom: 10, lat: 50, lon: 7 });
    page.sync.cameraMoved({ zoom: 11, lat: 50.5, lon: 7.25 });
    expect(page.timers).toHaveLength(1);
    page.timers[0]?.();
    expect(page.location.search).toBe(`?train=${TRAIN}&map=11.00,50.50000,7.25000`);
    expect(page.history.replaceState).toHaveBeenCalledTimes(1);
    expect(page.history.pushState).not.toHaveBeenCalled();
  });

  it("drops the camera from the address once the map rests on the untouched national overview", () => {
    const page = harness("?replay=1&map=5.32,50.88629,7.31246");
    page.sync.cameraMoved(null);
    page.timers[0]?.();
    expect(page.location.search).toBe("?replay=1");
    expect(page.history.pushState).not.toHaveBeenCalled();
  });

  it("writes a Land focus as its own entry", async () => {
    const page = harness("");
    await page.select({ land: "DE-BY" });
    expect(page.location.search).toBe("?land=DE-BY");
  });

  it("never pushes for what an apply changed, even when it differs from the address", async () => {
    const page = harness(`?station=${STATION}`, undefined, () => ({ stationId: null }));
    await vi.waitFor(() => expect(page.history.replaceState).toHaveBeenCalled());
    expect(page.history.pushState).not.toHaveBeenCalled();
    expect(page.entries).toEqual([""]);
  });

  it("drops a station the address names that does not exist by replacing the entry", async () => {
    const page = harness("?lang=pl");
    await page.select({ stationId: STATION });
    expect(page.entries).toEqual(["?lang=pl", `?lang=pl&station=${STATION}`]);
    await page.select({ stationId: null, missingStationId: STATION });
    expect(page.entries).toEqual(["?lang=pl", "?lang=pl"]);
    expect(page.history.pushState).toHaveBeenCalledTimes(1);
  });

  it("lets go of a linked train the API does not know, by replacing the entry, and keeps one that only failed", async () => {
    const page = harness(`?lang=pl&train=${TRAIN}`);
    await page.select({ stationId: null });
    expect(page.location.search).toBe(`?lang=pl&train=${TRAIN}`);
    await page.select({ missingTrainId: TRAIN });
    expect(page.entries).toEqual(["?lang=pl"]);
    expect(page.history.pushState).not.toHaveBeenCalled();
    await page.select({ land: "DE-BY" });
    expect(page.location.search).not.toContain("train=");
  });

  it("names a linked train again by replace when it is found after a 404", async () => {
    const page = harness(`?lang=pl&train=${TRAIN}`);
    await page.select({ missingTrainId: TRAIN });
    expect(page.location.search).toBe("?lang=pl");
    await page.select({ missingTrainId: null });
    expect(page.entries).toEqual([`?lang=pl&train=${TRAIN}`]);
    expect(page.history.pushState).not.toHaveBeenCalled();
  });

  it("tells which view parameters it could not read as they leave the address", () => {
    const onUnreadable = vi.fn();
    const location = {
      pathname: "/",
      search: "?lang=pl&train=nope&line=%25%25&replay=1",
      hash: "",
    };
    startUrlSync(
      {
        location,
        history: {
          pushState: vi.fn(),
          replaceState: vi.fn((_data: unknown, _unused: string, url: string) => {
            location.search = url.slice(1);
          }),
        },
        addPopListener: () => () => undefined,
        trainOfKey: async () => null,
        onUnreadable,
      },
      {
        snapshot: () => ({ selectedId: null, stationId: null, missingStationId: null, land: null }),
        subscribe: () => () => undefined,
        apply: () => undefined,
      },
    );
    expect(location.search).toBe("?lang=pl&replay=1");
    expect(onUnreadable).toHaveBeenCalledWith(["train", "line"]);
  });

  it("still pushes when the user closes a station that loaded", async () => {
    const page = harness(`?station=${STATION}`);
    await page.select({ stationId: null });
    expect(page.entries).toEqual([`?station=${STATION}`, ""]);
  });

  it("keeps a linked train in the address when the card swaps it for its frame key, and Back still leaves", async () => {
    const page = harness(
      "?lang=de",
      vi.fn(async (key: number) => (key === 42 ? TRAIN : null)),
    );
    await page.select({ selectedId: TRAIN });
    await page.select({ selectedId: "live:42" });
    expect(page.entries).toEqual(["?lang=de", `?lang=de&train=${TRAIN}`]);
    expect(page.history.replaceState).not.toHaveBeenCalled();
    page.back();
    expect(page.applied.at(-1)).toEqual({
      view: expect.objectContaining({ train: null }),
      cause: "pop",
    });
  });

  it("keeps the address train when a failed key lookup follows that same train", async () => {
    const page = harness(
      `?train=${TRAIN}`,
      vi.fn(async () => null),
    );
    await page.select({ selectedId: "live:42" });
    expect(page.location.search).toBe(`?train=${TRAIN}`);
  });

  it("does not name the previous train for another train whose key lookup failed", async () => {
    const trainOfKey = vi.fn(async (key: number) => (key === 1 ? TRAIN : null));
    const page = harness("", trainOfKey);
    await page.select({ selectedId: "live:1" });
    await vi.waitFor(() => expect(page.location.search).toBe(`?train=${TRAIN}`));
    await page.select({ selectedId: "live:2" });
    await vi.waitFor(() => expect(page.location.search).toBe(""));
  });
});
