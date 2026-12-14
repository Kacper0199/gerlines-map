import type { Journey } from "@gerlines/schema/journeys";
import { describe, expect, it } from "vitest";
import { createPanelStore } from "../state/panel-store.ts";
import { FIXTURES } from "./fixtures.ts";
import { transitLegs } from "./journey-view.ts";
import {
  createPlannerStore,
  formChanged,
  type PlannerStation,
  selectedJourney,
} from "./planner-store.ts";

const BREMEN: PlannerStation = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Bremen Hbf",
  stopId: "de:04011:13927",
  lon: 8.81,
  lat: 53.08,
};
const HAMBURG: PlannerStation = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "Hamburg Hbf",
  stopId: "de:02000:10950",
  lon: 10.0,
  lat: 53.55,
};

interface Call {
  readonly url: URL;
}

function api(answers: {
  journeys?: (url: URL) => Response;
  reliability?: (url: URL) => Response;
  shownAt?: () => number | null;
}) {
  const calls: Call[] = [];
  const fetch = async (input: string) => {
    const url = new URL(input, "http://local");
    calls.push({ url });
    if (url.pathname.endsWith("/reliability")) {
      return answers.reliability?.(url) ?? Response.json(FIXTURES.reliabilityBremenHamburg);
    }
    return (
      answers.journeys?.(url) ??
      Response.json(
        url.searchParams.get("cursor")?.startsWith("LATER")
          ? FIXTURES.bremenHamburgLater
          : FIXTURES.bremenHamburg,
      )
    );
  };
  const panel = createPanelStore();
  const shownAt = answers.shownAt ?? (() => null);
  return { calls, panel, store: createPlannerStore({ fetch, panel, shownAt }) };
}

function ready(store: ReturnType<typeof api>["store"]) {
  const results = store.getState().results;
  if (results.status !== "ready") throw new Error(`results are ${results.status}`);
  return results;
}

describe("planner store", () => {
  it("refuses to search without two different stations with stop ids, or without trains", async () => {
    const { store, calls } = api({});
    await store.getState().search();
    expect(store.getState().problem).toBe("stations");
    store.getState().setFrom(BREMEN);
    store.getState().setTo(BREMEN);
    await store.getState().search();
    expect(store.getState().problem).toBe("same");
    store.getState().setTo({ ...HAMBURG, stopId: null });
    await store.getState().search();
    expect(store.getState().problem).toBe("noStopId");
    store.getState().setTo(HAMBURG);
    for (const category of store.getState().categories) store.getState().toggleCategory(category);
    await store.getState().search();
    expect(store.getState().problem).toBe("categories");
    expect(calls).toHaveLength(0);
  });

  it("searches to a station abroad by the feed stop id the search answered", async () => {
    const { store, calls } = api({});
    store.getState().setFrom(BREMEN);
    store.getState().setTo({
      id: "7d062e86-a7af-5199-98c3-b2b62cd9b516",
      name: "Basel SBB",
      stopId: "ch:1:sloid:10",
      lon: 7.5895,
      lat: 47.5476,
    });
    await store.getState().search();
    expect(store.getState().problem).toBeNull();
    expect(calls[0]?.url.searchParams.get("to")).toBe("ch:1:sloid:10");
  });

  it("searches with the stop ids and the Berlin time, shows the first journey, then loads punctuality", async () => {
    const { store, calls } = api({});
    const state = store.getState();
    state.setFrom(BREMEN);
    state.setTo(HAMBURG);
    state.setTime("2026-11-10T07:00");
    await state.search();
    const journeysCall = calls[0]?.url;
    expect(journeysCall?.searchParams.get("from")).toBe("de:04011:13927");
    expect(journeysCall?.searchParams.get("time")).toBe("2026-11-10T06:00:00.000Z");
    expect(journeysCall?.searchParams.get("categories")).toBe("hsr,ld,night,rfast,reg,sbahn");
    const results = ready(store);
    expect(results.journeys).toHaveLength(5);
    expect(store.getState().selectedId).toBe(results.journeys[0]?.id);
    expect(store.getState().searched).toMatchObject({
      open: true,
      from: BREMEN.id,
      to: HAMBURG.id,
      time: "2026-11-10T07:00",
      categories: null,
    });
    expect(calls[1]?.url.searchParams.getAll("train")).toContain("hsr~001028~DB Fernverkehr AG");
    expect(store.getState().reliability.get("hsr~001028~DB Fernverkehr AG")).toMatchObject({
      status: "known",
      runs: 2,
    });
  });

  it("keeps the journey a link names when the search finds it", async () => {
    const { store } = api({});
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    const third = FIXTURES.bremenHamburg.journeys[2]?.id as string;
    await store.getState().search({ select: third });
    expect(selectedJourney(store.getState())?.id).toBe(third);
    await store.getState().search({ select: "ffffffffffffffff" });
    expect(store.getState().selectedId).toBe(FIXTURES.bremenHamburg.journeys[0]?.id);
  });

  it("sends only the chosen categories and the operator", async () => {
    const { store, calls } = api({});
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    store.getState().toggleCategory("hsr");
    store.getState().toggleCategory("ld");
    store.getState().setOperator("  metronom ");
    await store.getState().search();
    expect(calls[0]?.url.searchParams.get("categories")).toBe("night,rfast,reg,sbahn");
    expect(calls[0]?.url.searchParams.get("operators")).toBe("metronom");
    expect(store.getState().searched?.operator).toBe("metronom");
  });

  it("adds later journeys after the shown ones with the same query", async () => {
    const { store, calls } = api({});
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    store.getState().setTime("2026-11-10T07:00");
    await store.getState().search();
    store.getState().setTime("2026-11-11T09:00");
    await store.getState().page("later");
    const page = calls.find((call) => call.url.searchParams.has("cursor"))?.url;
    expect(page?.searchParams.get("cursor")).toBe(FIXTURES.bremenHamburg.laterCursor);
    expect(page?.searchParams.get("time")).toBeNull();
    const results = ready(store);
    expect(results.journeys.length).toBeGreaterThan(5);
    expect(results.laterCursor).toBe(FIXTURES.bremenHamburgLater.laterCursor);
    expect(results.earlierCursor).toBe(FIXTURES.bremenHamburg.earlierCursor);
  });

  it("keeps the shown journeys when a page fails and says so", async () => {
    let fail = false;
    const { store } = api({
      journeys: () =>
        fail
          ? Response.json({ error: "router_busy" }, { status: 503 })
          : Response.json(FIXTURES.bremenHamburg),
    });
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    await store.getState().search();
    fail = true;
    await store.getState().page("earlier");
    expect(ready(store)).toMatchObject({ paging: null, pageError: "busy" });
    expect(ready(store).journeys).toHaveLength(5);
  });

  it("shows the error of a failed search", async () => {
    const { store } = api({
      journeys: () => Response.json({ error: "stop_not_found" }, { status: 404 }),
    });
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    await store.getState().search();
    expect(store.getState().results).toEqual({ status: "error", error: "stop" });
  });

  it("marks punctuality unavailable for every train when that request fails", async () => {
    const { store } = api({
      reliability: () => Response.json({ error: "stats_unavailable" }, { status: 503 }),
    });
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    await store.getState().search();
    const entries = [...store.getState().reliability.values()];
    expect(entries.length).toBeGreaterThan(0);
    expect(
      entries.every((entry) => entry.status === "missing" && entry.reason === "unavailable"),
    ).toBe(true);
  });

  it("drops the answer of an older search", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetch = async (input: string) => {
      const url = new URL(input, "http://local");
      if (url.pathname.endsWith("/reliability"))
        return Response.json(FIXTURES.reliabilityBremenHamburg);
      if (url.searchParams.get("from") === "de:04011:13927") {
        await gate;
        return Response.json(FIXTURES.bremenHamburg);
      }
      return Response.json(FIXTURES.berlinMuenchen);
    };
    const store = createPlannerStore({ fetch, panel: createPanelStore() });
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    const older = store.getState().search();
    store.getState().setFrom({
      ...BREMEN,
      id: "33333333-3333-4333-8333-333333333333",
      stopId: "de:11000:900003201",
    });
    await store.getState().search();
    release();
    await older;
    expect(ready(store).journeys[0]?.legs[0]?.from.name).toBe("S+U Berlin Hauptbahnhof");
  });

  it("closes with nothing shown", async () => {
    const { store } = api({});
    store.getState().openPlanner();
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    await store.getState().search();
    store.getState().closePlanner();
    expect(store.getState()).toMatchObject({
      open: false,
      selectedId: null,
      results: { status: "idle" },
    });
    expect(store.getState().from).toEqual(BREMEN);
  });

  it("takes the shared slot: opening the planner closes statistics, and statistics set it aside with its search", async () => {
    const { store, panel, calls } = api({});
    panel.getState().open("stats");
    store.getState().openPlanner();
    expect(panel.getState().active).toBe("journeys");
    expect(store.getState().open).toBe(true);
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    await store.getState().search();
    const second = ready(store).journeys[1]?.id as string;
    store.getState().select(second);
    const asked = calls.length;
    panel.getState().open("stats");
    expect(store.getState()).toMatchObject({ open: false, selectedId: second });
    expect(store.getState().searched?.from).toBe(BREMEN.id);
    expect(ready(store).journeys.length).toBeGreaterThan(1);
    store.getState().openPlanner();
    expect(panel.getState().active).toBe("journeys");
    expect(store.getState()).toMatchObject({ open: true, selectedId: second });
    expect(calls).toHaveLength(asked);
  });

  it("sets itself aside with its search, as when another panel takes the slot", async () => {
    const { store, panel } = api({});
    store.getState().openPlanner();
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    await store.getState().search();
    store.getState().setAside();
    expect(panel.getState()).toMatchObject({ active: null, returnTo: null });
    expect(store.getState().open).toBe(false);
    expect(ready(store).journeys.length).toBeGreaterThan(0);
    store.getState().closePlanner();
    expect(store.getState().results.status).toBe("ready");
  });

  it("forgets a search it set aside when it is reset", async () => {
    const { store, panel } = api({});
    store.getState().openPlanner();
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    await store.getState().search();
    panel.getState().open("stats");
    store.getState().reset();
    expect(store.getState()).toMatchObject({ open: false, searched: null, from: null });
  });

  it("stays open with its journey while a train or station card holds the slot", async () => {
    const { store, panel } = api({});
    store.getState().openPlanner();
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    await store.getState().search();
    const shown = store.getState().selectedId;
    panel.getState().suspend();
    expect(panel.getState()).toMatchObject({ active: null, returnTo: "journeys" });
    expect(store.getState()).toMatchObject({ open: true, selectedId: shown });
    store.getState().openPlanner();
    expect(panel.getState()).toMatchObject({ active: null, returnTo: "journeys" });
    panel.getState().resume();
    expect(panel.getState().active).toBe("journeys");
    expect(store.getState().selectedId).toBe(shown);
  });

  it("closing gives the slot back, also while a card holds it", () => {
    const { store, panel } = api({});
    store.getState().openPlanner();
    panel.getState().suspend();
    store.getState().closePlanner();
    expect(panel.getState()).toMatchObject({ active: null, returnTo: null });
    expect(store.getState().open).toBe(false);
  });

  it("asks again for trains whose punctuality was unavailable", async () => {
    let failing = true;
    const { store, calls } = api({
      reliability: () =>
        failing
          ? Response.json({ error: "stats_unavailable" }, { status: 503 })
          : Response.json(FIXTURES.reliabilityBremenHamburg),
    });
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    await store.getState().search();
    failing = false;
    await store.getState().search();
    const asked = calls.filter((call) => call.url.pathname.endsWith("/reliability"));
    expect(asked).toHaveLength(2);
    expect(
      [...store.getState().reliability.values()].some((entry) => entry.status === "known"),
    ).toBe(true);
  });

  it("never leaves trains loading when a newer search or a close comes first", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetch = async (input: string) => {
      const url = new URL(input, "http://local");
      if (url.pathname.endsWith("/reliability")) {
        await gate;
        return Response.json(FIXTURES.reliabilityBremenHamburg);
      }
      return Response.json(FIXTURES.bremenHamburg);
    };
    const store = createPlannerStore({ fetch, panel: createPanelStore() });
    store.getState().openPlanner();
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    const first = store.getState().search();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    store.getState().closePlanner();
    release();
    await first;
    const entries = [...store.getState().reliability.values()];
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.some((entry) => entry.status === "loading")).toBe(false);
  });

  it("asks for punctuality in groups of 30 trains", async () => {
    const template = FIXTURES.bremenHamburg.journeys[0];
    if (!template) throw new Error("fixture has no journey");
    const many = Array.from({ length: 35 }, (_, index) => ({
      ...template,
      id: index.toString(16).padStart(16, "0"),
      departure: new Date(Date.parse(template.departure) + index * 60_000).toISOString(),
      legs: template.legs.map((leg) =>
        leg.kind === "transit" ? { ...leg, tripNumber: String(9000 + index) } : leg,
      ),
    }));
    const { store, calls } = api({
      journeys: () => Response.json({ ...FIXTURES.bremenHamburg, journeys: many }),
      reliability: (url) =>
        Response.json({
          ...FIXTURES.reliabilityBremenHamburg,
          trains: url.searchParams.getAll("train").map((key) => {
            const [category, number] = key.split("~");
            return {
              status: "missing",
              category,
              number,
              operator: null,
              reason: "no_observations",
            };
          }),
        }),
    });
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    await store.getState().search();
    const asked = calls.filter((call) => call.url.pathname.endsWith("/reliability"));
    expect(asked.map((call) => call.url.searchParams.getAll("train").length)).toEqual([30, 5]);
    const entries = [...store.getState().reliability.values()];
    expect(entries).toHaveLength(35);
    expect(
      entries.every((entry) => entry.status === "missing" && entry.reason === "no_observations"),
    ).toBe(true);
  });

  it("widens a search left empty by its filters to every train and operator", async () => {
    const { store, calls } = api({});
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    store.getState().toggleCategory("hsr");
    store.getState().setOperator("metronom");
    await store.getState().widen();
    expect(store.getState().categories).toHaveLength(6);
    expect(store.getState().operator).toBe("");
    const asked = calls.find((call) => !call.url.pathname.endsWith("/reliability"))?.url;
    expect(asked?.searchParams.get("categories")).toBe("hsr,ld,night,rfast,reg,sbahn");
    expect(asked?.searchParams.get("operators")).toBeNull();
  });
});

describe("planner store requests in flight", () => {
  /** A journeys fetch that waits until released or aborted, as the browser's does. */
  function heldApi() {
    const signals: AbortSignal[] = [];
    const releases: (() => void)[] = [];
    const fetch = (input: string, init?: RequestInit) => {
      const url = new URL(input, "http://local");
      if (url.pathname.endsWith("/reliability")) {
        return Promise.resolve(Response.json(FIXTURES.reliabilityBremenHamburg));
      }
      const signal = init?.signal ?? new AbortController().signal;
      signals.push(signal);
      return new Promise<Response>((resolve, reject) => {
        signal.addEventListener("abort", () =>
          reject(new DOMException("The request was aborted", "AbortError")),
        );
        releases.push(() => resolve(Response.json(FIXTURES.bremenHamburg)));
      });
    };
    const store = createPlannerStore({ fetch, panel: createPanelStore() });
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    return { store, signals, releases };
  }

  it("aborts the request of a search that a newer search supersedes", async () => {
    const { store, signals, releases } = heldApi();
    const older = store.getState().search();
    const newer = store.getState().search();
    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    await older;
    releases[1]?.();
    await newer;
    expect(ready(store).journeys).toHaveLength(5);
  });

  it("aborts a running page when a new search starts, and the request in flight when the results are cleared", async () => {
    const { store, signals, releases } = heldApi();
    const first = store.getState().search();
    releases[0]?.();
    await first;
    const page = store.getState().page("later");
    const search = store.getState().search();
    expect(signals[1]?.aborted).toBe(true);
    await page;
    store.getState().clearResults();
    expect(signals[2]?.aborted).toBe(true);
    await search;
    expect(store.getState().results.status).toBe("idle");
  });

  function busyThen(after: () => Response) {
    let journeyCalls = 0;
    const waits: number[] = [];
    const fetch = async (input: string) => {
      const url = new URL(input, "http://local");
      if (url.pathname.endsWith("/reliability")) {
        return Response.json(FIXTURES.reliabilityBremenHamburg);
      }
      journeyCalls += 1;
      return journeyCalls === 1
        ? Response.json({ error: "client_busy" }, { status: 429, headers: { "retry-after": "1" } })
        : after();
    };
    const store = createPlannerStore({
      fetch,
      panel: createPanelStore(),
      wait: async (ms) => {
        waits.push(ms);
      },
    });
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    return { store, waits, calls: () => journeyCalls };
  }

  it("waits as long as the API asks when this client is busy, then asks once more", async () => {
    const { store, waits, calls } = busyThen(() => Response.json(FIXTURES.bremenHamburg));
    await store.getState().search();
    expect(waits).toEqual([1_000]);
    expect(calls()).toBe(2);
    expect(ready(store).journeys).toHaveLength(5);
  });

  it("shows busy, not limited, when the client is still busy after the one retry", async () => {
    const { store, calls } = busyThen(() =>
      Response.json({ error: "client_busy" }, { status: 429, headers: { "retry-after": "1" } }),
    );
    await store.getState().search();
    expect(calls()).toBe(2);
    expect(store.getState().results).toEqual({ status: "error", error: "busy" });
  });

  it("does not ask again for a search superseded while it waits", async () => {
    let journeyCalls = 0;
    const fetch = async (input: string) => {
      const url = new URL(input, "http://local");
      if (url.pathname.endsWith("/reliability")) {
        return Response.json(FIXTURES.reliabilityBremenHamburg);
      }
      journeyCalls += 1;
      return journeyCalls === 1
        ? Response.json({ error: "client_busy" }, { status: 429, headers: { "retry-after": "5" } })
        : Response.json(FIXTURES.bremenHamburg);
    };
    let waited: () => void = () => undefined;
    const store = createPlannerStore({
      fetch,
      panel: createPanelStore(),
      wait: (_ms, signal) =>
        new Promise<void>((resolve) => {
          waited = resolve;
          signal.addEventListener("abort", () => resolve());
        }),
    });
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    const older = store.getState().search();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const newer = store.getState().search();
    await older;
    await newer;
    waited();
    expect(journeyCalls).toBe(2);
    expect(ready(store).journeys).toHaveLength(5);
  });
});

describe("planner options", () => {
  const BERLIN: PlannerStation = {
    ...BREMEN,
    id: "b",
    name: "Berlin Hbf",
    stopId: "de:11000:900003201",
  };
  const MUENCHEN: PlannerStation = {
    ...BREMEN,
    id: "m",
    name: "München Hbf",
    stopId: "de:09162:100",
  };
  const ERFURT: PlannerStation = {
    ...BREMEN,
    id: "e",
    name: "Erfurt Hbf",
    stopId: "de:16051:8010101",
  };
  const journeysCalls = (calls: readonly Call[]) =>
    calls
      .filter(({ url }) => url.pathname.endsWith("/journeys"))
      .map(({ url }) => url.searchParams);

  function planned(answers: Parameters<typeof api>[0] = {}) {
    const made = api({
      journeys: (url) =>
        Response.json(
          url.searchParams.get("maxChanges") === "0"
            ? {
                ...FIXTURES.viaErfurt,
                journeys: FIXTURES.viaErfurt.journeys.map((journey) => ({
                  ...journey,
                  legs: journey.legs.slice(-1),
                })),
              }
            : FIXTURES.viaErfurt,
        ),
      ...answers,
    });
    made.store.getState().setFrom(BERLIN);
    made.store.getState().setTo(MUENCHEN);
    return made;
  }

  it("leaves at the instant the map shows while no time is chosen, and rates by that day", async () => {
    let shown = Date.parse("2026-11-06T16:20:31Z");
    const { store, calls } = planned({ shownAt: () => shown });
    await store.getState().search();
    expect(journeysCalls(calls)[0]?.get("time")).toBe("2026-11-06T16:20:00.000Z");
    const rated = calls.filter(({ url }) => url.pathname.endsWith("/reliability"));
    expect(rated[0]?.url.searchParams.get("at")).toBe("2026-11-06T16:00:00.000Z");
    store.getState().setTime("2026-11-17T07:00");
    await store.getState().search();
    expect(journeysCalls(calls)[1]?.get("time")).toBe("2026-11-17T06:00:00.000Z");
    expect(rated).toHaveLength(
      calls.filter(({ url }) => url.pathname.endsWith("/reliability")).length,
    );
    shown = Date.parse("2026-11-07T09:00:00Z");
    await store.getState().search();
    expect(calls.at(-1)?.url.searchParams.get("at")).toBe("2026-11-07T09:00:00.000Z");
  });

  it("passes the options to the search and searches again only after a first search", async () => {
    const { store, calls } = planned();
    await store.getState().refresh();
    expect(calls).toHaveLength(0);
    store.getState().setVia(ERFURT);
    store.getState().setViaStay(60);
    store.getState().setPreset("fast");
    store.getState().setTransferBuffer(5);
    await store.getState().search();
    const params = journeysCalls(calls)[0];
    expect(params?.get("via")).toBe(ERFURT.stopId);
    expect(params?.get("viaStay")).toBe("60");
    expect(params?.get("preset")).toBe("fast");
    expect(params?.get("transferBuffer")).toBe("5");
    expect(formChanged(store.getState())).toBe(false);
    const kept = FIXTURES.viaErfurt.journeys[2]?.id ?? "";
    store.getState().select(kept);
    store.getState().setTransferBuffer(10);
    expect(formChanged(store.getState())).toBe(true);
    const { reveals } = store.getState();
    await store.getState().refresh();
    expect(journeysCalls(calls)).toHaveLength(2);
    expect(store.getState().selectedId).toBe(kept);
    expect(store.getState().reveals).toBe(reveals);
  });

  it("refuses a stop on the way at an end, and only kinds the regional preset leaves out", async () => {
    const { store, calls } = planned();
    store.getState().setVia(BERLIN);
    await store.getState().search();
    expect(store.getState().problem).toBe("via");
    store.getState().setVia(null);
    store.getState().setPreset("regional");
    for (const category of ["rfast", "reg", "sbahn"] as const) {
      store.getState().toggleCategory(category);
    }
    await store.getState().search();
    expect(store.getState().problem).toBe("categories");
    expect(calls).toHaveLength(0);
  });

  it("offers trains that fit a leg, puts one in, keeps it through paging and takes it back", async () => {
    const { store, calls } = planned();
    await store.getState().search();
    const original = ready(store).journeys[0];
    if (!original) throw new Error("the fixture has a journey");
    await store.getState().findAlternatives(original.id, 2);
    const asked = journeysCalls(calls).at(-1);
    expect(asked?.get("maxChanges")).toBe("0");
    expect(asked?.get("from")).toBe("de:16051:8010101");
    const offered = store.getState().alternatives;
    expect(offered?.status).toBe("ready");
    const leg = offered?.legs[0];
    if (!leg) throw new Error("a train is offered");
    store.getState().takeAlternative(leg);
    expect(store.getState().alternatives).toBeNull();
    expect(selectedJourney(store.getState())?.arrival).toBe(leg.arrival);
    await store.getState().page("later");
    expect(selectedJourney(store.getState())?.arrival).toBe(leg.arrival);
    store.getState().restoreJourney(original.id);
    expect(selectedJourney(store.getState())).toEqual(original);
    expect(store.getState().originals.size).toBe(0);
  });

  it("says when the other trains cannot be searched, and drops the list with another journey", async () => {
    let fail = false;
    const { store } = planned({
      journeys: () =>
        fail
          ? Response.json({ error: "router_unavailable" }, { status: 503 })
          : Response.json(FIXTURES.viaErfurt),
    });
    await store.getState().search();
    fail = true;
    const [first, second] = ready(store).journeys;
    await store.getState().findAlternatives(first?.id ?? "", 0);
    expect(store.getState().alternatives?.status).toBe("error");
    store.getState().select(second?.id ?? "");
    expect(store.getState().alternatives).toBeNull();
  });
});

describe("renewing the shown journeys", () => {
  const start = Date.parse("2026-11-10T06:00:00Z");
  const asked = (calls: readonly Call[]) =>
    calls
      .filter(({ url }) => url.pathname.endsWith("/journeys"))
      .map(({ url }) => url.searchParams);

  it("asks the same search at the map's instant and keeps every row in its place", async () => {
    let now = start;
    let late = false;
    const { store, calls } = api({
      shownAt: () => now,
      journeys: () => {
        if (!late) return Response.json(FIXTURES.bremenHamburg);
        const journeys = FIXTURES.bremenHamburg.journeys
          .slice(1)
          .map((journey) => ({ ...journey, arrival: "2026-11-10T23:00:00.000Z" }));
        return Response.json({ ...FIXTURES.bremenHamburg, journeys: journeys.reverse() });
      },
    });
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    await store.getState().search();
    const before = ready(store).journeys;
    const { selectedId, reveals } = store.getState();
    late = true;
    now = start + 5 * 60_000;
    await store.getState().renew();
    const after = ready(store).journeys;
    expect(after.map(({ id }) => id)).toEqual(before.map(({ id }) => id));
    expect(after[0]).toBe(before[0]);
    expect(after[1]?.arrival).toBe("2026-11-10T23:00:00.000Z");
    expect(store.getState()).toMatchObject({ selectedId, reveals });
    const [first, again] = asked(calls);
    expect(again?.get("time")).toBe(first?.get("time"));
    expect(again?.get("at")).toBe("2026-11-10T06:05:00.000Z");
  });

  it("holds the start of a search made before the first trains were there", async () => {
    let now: number | null = null;
    const { store, calls } = api({ shownAt: () => now });
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    await store.getState().search();
    now = start;
    await store.getState().renew();
    now = start + 5 * 60_000;
    await store.getState().renew();
    expect(asked(calls).map((query) => query.get("time"))).toEqual([
      null,
      "2026-11-10T06:00:00.000Z",
      "2026-11-10T06:00:00.000Z",
    ]);
  });

  it("keeps what is shown when the realtime cannot be read, and asks nothing without a search", async () => {
    let down = false;
    const { store, calls } = api({
      shownAt: () => start,
      journeys: () =>
        down ? new Response("", { status: 503 }) : Response.json(FIXTURES.bremenHamburg),
    });
    await store.getState().renew();
    expect(calls).toHaveLength(0);
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    await store.getState().search();
    const before = ready(store);
    down = true;
    await store.getState().renew();
    expect(ready(store)).toBe(before);
  });

  const SOURCE = {
    id: "db-iris",
    role: "observations",
    name: "IRIS",
    attribution: "DB",
    licence: { id: "CC-BY-4.0", url: null },
    link: null,
    version: null,
    from: null,
    to: null,
  };
  const late = (journey: Journey): Journey => ({
    ...journey,
    departure: "2026-11-10T22:00:00.000Z",
    arrival: "2026-11-10T23:00:00.000Z",
    legs: journey.legs.map((leg) =>
      leg.kind === "walk"
        ? leg
        : {
            ...leg,
            realtime: true,
            cancelled: true,
            departure: "2026-11-10T22:00:00.000Z",
            arrival: "2026-11-10T23:00:00.000Z",
            from: { ...leg.from, time: "2026-11-10T22:00:00.000Z", track: "99", cancelled: true },
            live: {
              tripInstanceId: "11111111-1111-4111-8111-111111111111",
              serviceDate: "2026-11-10",
              sourceId: "db-iris",
              knownAt: "2026-11-10T06:00:00.000Z",
              ageSeconds: 0,
              departureDelayS: 60,
              arrivalDelayS: 60,
            },
          },
    ),
  });
  const withLive = () => ({
    ...FIXTURES.bremenHamburg,
    journeys: FIXTURES.bremenHamburg.journeys.map(late),
    sources: [SOURCE],
  });

  it.each(["fails", "answers one row"])(
    "takes what was known later off the rows when the map goes back and the renewal %s",
    async (how) => {
      let now = start;
      let answer = () => Response.json(withLive());
      const { store } = api({ shownAt: () => now, journeys: () => answer() });
      store.getState().setFrom(BREMEN);
      store.getState().setTo(HAMBURG);
      await store.getState().search();
      expect(ready(store).liveSources).toHaveLength(1);
      now = start - 60 * 60_000;
      const [first] = FIXTURES.bremenHamburg.journeys;
      answer = () =>
        how === "fails"
          ? new Response("", { status: 503 })
          : Response.json({ ...FIXTURES.bremenHamburg, journeys: [first] });
      await store.getState().renew();
      const results = ready(store);
      for (const journey of results.journeys) {
        const planned = FIXTURES.bremenHamburg.journeys.find(({ id }) => id === journey.id);
        expect(journey.departure).toBe(planned?.departure);
        expect(journey.arrival).toBe(planned?.arrival);
        for (const leg of transitLegs(journey)) {
          expect(leg.live ?? null).toBeNull();
          expect(leg).toMatchObject({ realtime: false, cancelled: false });
          expect(leg.from).toMatchObject({ cancelled: false, track: leg.from.scheduledTrack });
          expect(leg.departure).toBe(leg.scheduledDeparture);
        }
      }
      expect(results.liveSources).toEqual([]);
      expect(results.liveUnavailable).toBe(how === "fails");
    },
  );

  it("keeps the sources of rows a renewal did not answer", async () => {
    let now = start;
    let answer: () => unknown = withLive;
    const { store } = api({ shownAt: () => now, journeys: () => Response.json(answer()) });
    store.getState().setFrom(BREMEN);
    store.getState().setTo(HAMBURG);
    await store.getState().search();
    now = start + 5 * 60_000;
    answer = () => ({
      ...withLive(),
      journeys: withLive().journeys.slice(0, 1),
      sources: [{ ...SOURCE, id: "gtfs-de-rt" }],
    });
    await store.getState().renew();
    expect(ready(store).liveSources.map(({ id }) => id)).toEqual(["gtfs-de-rt", "db-iris"]);
  });
});
