import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  parseStatsAddress,
  type StatsAddressEnvironment,
  startStatsAddressSync,
  writeStatsAddress,
} from "./stats-address.ts";
import { initialStatsState, useStatsStore } from "./store.ts";

const STATION = "4eda9b92-2ddf-5610-b59b-ed665a8b2610";
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("statistics in the address", () => {
  it("reads the view, the period and a station, line or train", () => {
    expect(parseStatsAddress("?sview=outlook&speriod=30d&strain=99999")).toEqual({
      view: "outlook",
      period: { kind: "days", count: 30 },
      area: { kind: "train", number: "99999" },
    });
    expect(parseStatsAddress(`?speriod=2026-11&sstation=${STATION.toUpperCase()}`)).toEqual({
      view: "history",
      period: { kind: "month", year: 2026, month: 11 },
      area: { kind: "station", id: STATION },
    });
    expect(parseStatsAddress("?speriod=2026-11-01,2026-11-13&sline=ICE%2010").period).toEqual({
      kind: "custom",
      from: "2026-11-01",
      to: "2026-11-13",
    });
    expect(parseStatsAddress("?sline=ICE%2010").area).toEqual({ kind: "line", name: "ICE 10" });
  });

  it("reads what it cannot read as the defaults", () => {
    expect(parseStatsAddress("?sview=nope&speriod=2026-13&strain=a.b&sstation=x&sline=")).toEqual({
      view: "history",
      period: { kind: "today" },
      area: null,
    });
    expect(parseStatsAddress("?speriod=2026-11-13,2026-11-01").period).toEqual({ kind: "today" });
    expect(parseStatsAddress("?speriod=2020-01").period).toEqual({ kind: "today" });
  });

  it("writes only what differs from the defaults, beside the other parameters as they were", () => {
    expect(
      writeStatsAddress("?lang=pl&map=7.00,51.00000,10.00000&panel=stats", {
        view: "record",
        period: { kind: "days", count: 7 },
        area: { kind: "line", name: "RE 1" },
      }),
    ).toBe("?lang=pl&map=7.00,51.00000,10.00000&panel=stats&sview=record&speriod=7d");
    expect(
      writeStatsAddress("?panel=stats", {
        view: "history",
        period: { kind: "today" },
        area: { kind: "line", name: "RE 1" },
      }),
    ).toBe("?panel=stats&sline=RE%201");
    expect(
      writeStatsAddress("?panel=stats&sview=outlook&strain=99999", {
        view: "outlook",
        period: { kind: "today" },
        area: { kind: "train", number: "99999" },
      }),
    ).toBe("?panel=stats&sview=outlook");
    expect(
      writeStatsAddress("?sview=outlook&speriod=7d&lang=de", {
        view: "history",
        period: { kind: "today" },
        area: { kind: "land", code: "DE-BY" },
      }),
    ).toBe("?lang=de");
    expect(writeStatsAddress("?sview=outlook&strain=1", null)).toBe("");
  });
});

function page(search: string, shown: boolean) {
  const location = { pathname: "/", search, hash: "" };
  const calls: string[] = [];
  const pops = new Set<() => void>();
  const shownListeners = new Set<() => void>();
  let isShown = shown;
  let traversals = 0;
  const stations = new Map([[STATION, "Köln Hbf"]]);
  const environment: StatsAddressEnvironment = {
    location,
    history: {
      pushState: () => undefined,
      replaceState: (_: unknown, __: string, url?: string | URL | null) => {
        const next = String(url).replace("/", "");
        calls.push(next);
        location.search = next;
      },
    },
    addPopListener: (listener) => {
      pops.add(listener);
      return () => pops.delete(listener);
    },
    shown: () => isShown,
    traversals: () => traversals,
    subscribeShown: (listener) => {
      shownListeners.add(listener);
      return () => shownListeners.delete(listener);
    },
    loadStation: async (id) => {
      if (id === "22222222-2222-5222-8222-222222222222") return "failed";
      const name = stations.get(id);
      return name === undefined ? "not-found" : { id, name };
    },
  };
  const sync = startStatsAddressSync(environment, useStatsStore);
  return {
    sync,
    location,
    calls,
    show: (next: boolean) => {
      isShown = next;
      for (const listener of shownListeners) listener();
    },
    pop: (next: string) => {
      traversals += 1;
      location.search = next;
      for (const listener of pops) listener();
    },
    /** Back or Forward as a browser runs it: the panel history opens the panel and a microtask runs before this sync hears it. */
    traverse: async (next: string, panelShown: boolean) => {
      traversals += 1;
      location.search = next;
      isShown = panelShown;
      for (const listener of shownListeners) listener();
      await settle();
      for (const listener of pops) listener();
    },
  };
}

describe("the statistics address sync", () => {
  beforeEach(() => useStatsStore.setState(initialStatsState()));
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
  });

  it("restores the view, period and train a link names, the train in the address only beside the view that shows it", async () => {
    const t = page("?panel=stats&sview=outlook&speriod=30d&strain=99999", true);
    stop = t.sync.stop;
    const state = useStatsStore.getState();
    expect(state.view).toBe("outlook");
    expect(state.period).toEqual({ kind: "days", count: 30 });
    expect(state.area).toEqual({ kind: "train", number: "99999" });
    await settle();
    expect(t.location.search).toBe("?panel=stats&sview=outlook&speriod=30d");
    useStatsStore.getState().setView("history");
    await settle();
    expect(t.location.search).toBe("?panel=stats&speriod=30d&strain=99999");
  });

  it("restores a station by its name once the lookup answers, keeping it in the address meanwhile", async () => {
    const t = page(`?panel=stats&sstation=${STATION}`, true);
    stop = t.sync.stop;
    expect(useStatsStore.getState().kind).toBe("station");
    await settle();
    await settle();
    expect(useStatsStore.getState().area).toEqual({
      kind: "station",
      id: STATION,
      name: "Köln Hbf",
    });
    expect(t.location.search).toBe(`?panel=stats&sstation=${STATION}`);
  });

  it("drops a station no lookup finds", async () => {
    const nowhere = "00000000-0000-5000-8000-000000000000";
    const t = page(`?panel=stats&sstation=${nowhere}`, true);
    stop = t.sync.stop;
    await settle();
    await settle();
    expect(t.location.search).toBe("?panel=stats");
  });

  it("writes each change of the shown panel into the current entry", async () => {
    const t = page("?panel=stats", true);
    stop = t.sync.stop;
    useStatsStore.getState().setView("record");
    useStatsStore.getState().setPeriod({ kind: "month", year: 2026, month: 11 });
    await settle();
    expect(t.location.search).toBe("?panel=stats&sview=record&speriod=2026-11");
  });

  it("leaves the address once the panel goes and comes back with it", async () => {
    const t = page("?panel=stats&sview=outlook", true);
    stop = t.sync.stop;
    t.location.search = "?lang=pl&sview=outlook";
    t.show(false);
    await settle();
    expect(t.location.search).toBe("?lang=pl");
    t.location.search = "?lang=pl&panel=stats";
    t.show(true);
    await settle();
    expect(t.location.search).toBe("?lang=pl&panel=stats&sview=outlook");
  });

  it("drops its parameters from an address without the panel and reads none of them", () => {
    const t = page("?sview=outlook&speriod=30d&lang=de", false);
    stop = t.sync.stop;
    expect(useStatsStore.getState().view).toBe("history");
    expect(t.location.search).toBe("?lang=de");
  });

  it("follows Back to an entry with another view", () => {
    const t = page("?panel=stats&sview=outlook", true);
    stop = t.sync.stop;
    t.pop("?panel=stats&sview=record&speriod=7d");
    expect(useStatsStore.getState().view).toBe("record");
    expect(useStatsStore.getState().period).toEqual({ kind: "days", count: 7 });
  });

  it("goes Back across entries with other areas: the named station, not the last one picked, and Germany without one", async () => {
    const other = "11111111-1111-5111-8111-111111111111";
    const t = page("?panel=stats&strain=99999", true);
    stop = t.sync.stop;
    useStatsStore.getState().setArea({ kind: "station", id: other, name: "Elsewhere" });
    useStatsStore.getState().setArea({ kind: "train", number: "99999" });
    t.pop(`?panel=stats&sstation=${STATION}`);
    await settle();
    await settle();
    expect(useStatsStore.getState().area).toEqual({
      kind: "station",
      id: STATION,
      name: "Köln Hbf",
    });
    expect(t.location.search).toBe(`?panel=stats&sstation=${STATION}`);
    t.pop("?panel=stats&sview=outlook");
    await settle();
    expect(useStatsStore.getState().area).toEqual({ kind: "network" });
    expect(t.location.search).toBe("?panel=stats&sview=outlook");
    t.pop("?panel=stats&land=DE-BY");
    await settle();
    expect(useStatsStore.getState().area).toEqual({ kind: "network" });
    expect(t.location.search).toBe("?panel=stats&land=DE-BY");
  });

  it("keeps a station in the address when its lookup fails for a moment, and drops it only when it is not found", async () => {
    const flaky = "22222222-2222-5222-8222-222222222222";
    const t = page(`?panel=stats&sstation=${flaky}`, true);
    stop = t.sync.stop;
    await settle();
    await settle();
    expect(t.location.search).toBe(`?panel=stats&sstation=${flaky}`);
  });

  it("brings a train back on Back after Germany was picked in a later entry", async () => {
    const t = page("?panel=stats&strain=99999", true);
    stop = t.sync.stop;
    t.location.search = "?panel=stats";
    useStatsStore.getState().setKind("network");
    await settle();
    t.pop("?panel=stats&strain=99999");
    await settle();
    expect(useStatsStore.getState().area).toEqual({ kind: "train", number: "99999" });
    expect(t.location.search).toBe("?panel=stats&strain=99999");
  });

  it("reads the entry Back and Forward reach even when the panel opens and a write runs before its listener", async () => {
    const t = page("?panel=stats&strain=99999", true);
    stop = t.sync.stop;
    await t.traverse("?lang=pl", false);
    useStatsStore.getState().setKind("network");
    await t.traverse("?lang=pl&panel=stats&strain=99999", true);
    await settle();
    expect(useStatsStore.getState().area).toEqual({ kind: "train", number: "99999" });
    expect(t.location.search).toBe("?lang=pl&panel=stats&strain=99999");
    await t.traverse("?lang=pl", false);
    await t.traverse("?lang=pl&panel=stats", true);
    await settle();
    expect(useStatsStore.getState().area).toEqual({ kind: "network" });
    expect(t.location.search).toBe("?lang=pl&panel=stats");
  });
});
