import { describe, expect, it } from "vitest";
import { createPanelStore, type PanelId } from "../state/panel-store.ts";
import { createStepGate, type HistoryMode } from "./history-step.ts";
import {
  type AddressedPanel,
  panelOf,
  startPanelSync,
  startWhenPanelShown,
  writePanel,
} from "./panel-sync.ts";

function setup(
  search = "",
  step?: (mode: HistoryMode) => HistoryMode,
  before?: (panels: ReturnType<typeof createPanelStore>) => void,
) {
  const panels = createPanelStore();
  before?.(panels);
  const location = { pathname: "/", search, hash: "" };
  const entries = [search];
  let index = 0;
  const calls: string[] = [];
  const pops = new Set<() => void>();
  const opened: string[] = [];
  let lineId: string | null = null;
  const lineListeners = new Set<() => void>();
  const history = {
    pushState: (_: unknown, __: string, url?: string | URL | null) => {
      const next = String(url).replace("/", "");
      calls.push(`push ${next}`);
      entries.splice(index + 1, entries.length, next);
      index += 1;
      location.search = next;
    },
    replaceState: (_: unknown, __: string, url?: string | URL | null) => {
      const next = String(url).replace("/", "");
      calls.push(`replace ${next}`);
      entries[index] = next;
      location.search = next;
    },
  };
  const sync = startPanelSync(
    {
      location,
      history,
      addPopListener: (listener) => {
        pops.add(listener);
        return () => pops.delete(listener);
      },
      ...(step === undefined ? {} : { step }),
    },
    {
      shown: () => panels.getState().active ?? panels.getState().returnTo,
      subscribe: (listener) => {
        lineListeners.add(listener);
        const stop = panels.subscribe(listener);
        return () => {
          lineListeners.delete(listener);
          stop();
        };
      },
      lineId: () => lineId,
      open: (panel: AddressedPanel, lineId: string | null, from: AddressedPanel | null) => {
        opened.push([panel, lineId, from ? `from ${from}` : null].filter(Boolean).join(" "));
        panels.getState().open(panel);
      },
      close: (panel: AddressedPanel) => panels.getState().close(panel),
    },
  );
  const go = (step: number) => {
    index += step;
    location.search = entries[index] ?? "";
    for (const listener of pops) listener();
  };
  return {
    sync,
    panels,
    location,
    calls,
    opened,
    entries: () => entries.slice(),
    back: () => go(-1),
    forward: () => go(1),
    open: (id: PanelId) => panels.getState().open(id),
    lines: (next: string) => history.replaceState(null, "", `/${next}`),
    setLine: (id: string | null) => {
      lineId = id;
      for (const listener of lineListeners) listener();
    },
    close: (id: PanelId) => panels.getState().close(id),
  };
}

describe("the panel in the address", () => {
  it("is read from panel=, else from the lines view of a shared link", () => {
    expect(panelOf("?panel=stats")).toBe("stats");
    expect(panelOf("?panel=journeys")).toBeNull();
    expect(panelOf("?lines=1")).toBe("lines");
    expect(panelOf("?line=db.ice-10")).toBe("line");
    expect(panelOf("?map=7.00,51.00000,10.00000")).toBeNull();
  });

  it("is written beside the other parameters, which stay as they were", () => {
    expect(writePanel("?at=2026-11-13T11:00:00Z&map=7.00,51.0,10.0", "stats")).toBe(
      "?at=2026-11-13T11:00:00Z&map=7.00,51.0,10.0&panel=stats",
    );
    expect(writePanel("?panel=stats&lang=de", null)).toBe("?lang=de");
  });
});

describe("panels in the browser history", () => {
  it("makes opening and closing a panel steps that Back and Forward undo", () => {
    const t = setup("?at=2026-11-13T11:00:00Z");
    t.open("stats");
    expect(t.calls).toEqual(["push ?at=2026-11-13T11:00:00Z&panel=stats"]);
    t.back();
    expect(t.panels.getState().active).toBeNull();
    expect(t.location.search).toBe("?at=2026-11-13T11:00:00Z");
    t.forward();
    expect(t.panels.getState().active).toBe("stats");
    expect(t.calls).toHaveLength(1);
  });

  it("goes back from Statistics to the Lines explorer it replaced", () => {
    const t = setup();
    t.open("lines");
    t.open("stats");
    t.back();
    expect(t.panels.getState().active).toBe("lines");
    t.back();
    expect(t.panels.getState().active).toBeNull();
  });

  it("goes back from a line to the explorer and forward to the line it named", () => {
    const t = setup();
    t.open("lines");
    t.setLine("db.ice-10");
    t.lines("?panel=lines&line=db.ice-10");
    t.open("line");
    expect(t.entries()).toEqual(["", "?lines=1&panel=lines", "?line=db.ice-10&panel=line"]);
    t.back();
    expect(t.panels.getState().active).toBe("lines");
    t.forward();
    expect(t.panels.getState().active).toBe("line");
    expect(t.opened.at(-1)).toBe("line db.ice-10 from lines");
  });

  it("makes a line opened over another line its own step", () => {
    const t = setup();
    t.setLine("db.ice-10");
    t.open("line");
    t.setLine("db.ice-4");
    expect(t.entries()).toEqual(["", "?line=db.ice-10&panel=line", "?line=db.ice-4&panel=line"]);
    t.back();
    expect(t.opened.at(-1)).toBe("line db.ice-10 from line");
  });

  it("opens a line from the explorer only when Back or Forward comes from the explorer", () => {
    const t = setup();
    t.open("lines");
    t.setLine("db.ice-10");
    t.open("line");
    t.back();
    t.forward();
    expect(t.opened.at(-1)).toBe("line db.ice-10 from lines");
    const home = setup();
    home.setLine("db.ice-4");
    home.open("line");
    home.back();
    home.forward();
    expect(home.opened.at(-1)).toBe("line db.ice-4");
  });

  it("keeps the entry before the explorer free of it, also when the lines address was written into it first", () => {
    const t = setup("?map=7.00,51.00000,10.00000");
    t.lines("?map=7.00,51.00000,10.00000&lines=1");
    t.open("lines");
    expect(t.entries()).toEqual([
      "?map=7.00,51.00000,10.00000",
      "?map=7.00,51.00000,10.00000&lines=1&panel=lines",
    ]);
    t.back();
    expect(t.panels.getState().active).toBeNull();
  });

  it("opens the explorer a shared link names on load without a new entry", () => {
    const t = setup("?lines=1");
    expect(t.panels.getState().active).toBe("lines");
    expect(t.calls).toEqual([]);
  });

  it("keeps the panel and the address while a train or station card sets it aside", () => {
    const t = setup();
    t.open("stats");
    t.calls.length = 0;
    t.panels.getState().suspend();
    t.panels.getState().resume();
    expect(t.calls).toEqual([]);
  });

  it("only rewrites the entry the planner made on a step to or from the journey planner", () => {
    const t = setup();
    t.open("stats");
    t.calls.length = 0;
    t.open("journeys");
    expect(t.calls).toEqual(["replace "]);
  });

  it("rewrites the entry another sync pushed for the same click instead of adding a second one", () => {
    const step = createStepGate(() => undefined);
    const t = setup("?train=x", step);
    step("pushState");
    t.open("stats");
    expect(t.calls).toEqual(["replace ?train=x&panel=stats"]);
  });

  it("leaves a panel the visitor opened before the sync started and writes it over the one the address named", () => {
    const t = setup("?panel=stats", undefined, (panels) => panels.getState().open("journeys"));
    expect(t.panels.getState().active).toBe("journeys");
    expect(t.location.search).toBe("");
    expect(t.calls).toEqual(["replace "]);
  });

  it("drops a panel the app has not got from the address on load and keeps the rest in place", () => {
    const t = setup("?lang=pl&panel=bogus&map=7.00,51.00000,10.00000");
    expect(t.panels.getState().active).toBeNull();
    expect(t.location.search).toBe("?lang=pl&map=7.00,51.00000,10.00000");
    expect(t.calls).toEqual(["replace ?lang=pl&map=7.00,51.00000,10.00000"]);
  });

  it("keeps the journey planner's own panel name out of the cleaning", () => {
    const t = setup("?plan=1");
    expect(t.calls).toEqual([]);
  });

  it("opens the panel a link names on load without a new entry", () => {
    const t = setup("?panel=inview");
    expect(t.panels.getState().active).toBe("inview");
    expect(t.calls).toEqual([]);
  });
});

describe("a panel's own address sync", () => {
  function watch(search: string, shown: AddressedPanel | null = null) {
    let current = shown;
    const listeners = new Set<() => void>();
    const started: string[] = [];
    const handle = startWhenPanelShown(
      "stats",
      {
        search: () => search,
        shown: () => current,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      () => {
        started.push("start");
        return { stop: () => started.push("stop") };
      },
    );
    return {
      handle,
      started,
      show: (panel: AddressedPanel | null) => {
        current = panel;
        for (const listener of listeners) listener();
      },
      listeners,
    };
  }

  it("starts at once when the address names the panel", () => {
    expect(watch("?panel=stats&sview=outlook").started).toEqual(["start"]);
  });

  it("waits until the panel opens, starts once and stops listening", () => {
    const t = watch("?lang=pl");
    expect(t.started).toEqual([]);
    t.show("lines");
    expect(t.started).toEqual([]);
    t.show("stats");
    t.show(null);
    t.show("stats");
    expect(t.started).toEqual(["start"]);
    expect(t.listeners.size).toBe(0);
    t.handle.stop();
    expect(t.started).toEqual(["start", "stop"]);
  });

  it("never starts once stopped before the panel opened", () => {
    const t = watch("");
    t.handle.stop();
    t.show("stats");
    expect(t.started).toEqual([]);
  });
});
