import { beforeEach, describe, expect, it } from "vitest";
import { startStatsAddressSync } from "../stats/stats-address.ts";
import { initialStatsState, useStatsStore } from "../stats/store.ts";
import { startAddressSyncs } from "./address-syncs.ts";

const settle = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

function browser(first: string) {
  const entries = [first];
  let index = 0;
  const pops: (() => void)[] = [];
  const location = {
    pathname: "/",
    get search() {
      return entries[index] as string;
    },
    hash: "",
  };
  const history = {
    pushState: (_: unknown, __: string, url?: string | URL | null) => {
      entries.splice(index + 1);
      entries.push(String(url).slice(1));
      index += 1;
    },
    replaceState: (_: unknown, __: string, url?: string | URL | null) => {
      entries[index] = String(url).slice(1);
    },
  };
  const addPopListener = (listener: () => void) => {
    pops.push(listener);
    return () => pops.splice(pops.indexOf(listener), 1);
  };
  const back = async () => {
    index -= 1;
    for (const listener of [...pops]) {
      listener();
      await settle();
    }
  };
  return { entries, location, history, addPopListener, back };
}

describe("the address syncs on Back", () => {
  beforeEach(() => useStatsStore.setState(initialStatsState()));

  it("hears the Back and Forward counter before every sync", async () => {
    const heard: string[] = [];
    const page = browser("");
    const addPopListener = (listener: () => void) => page.addPopListener(listener);
    const syncs = startAddressSyncs({
      addPopListener: (listener) =>
        addPopListener(() => {
          heard.push("count");
          listener();
        }),
      url: () => {
        addPopListener(() => heard.push("url"));
        return { stop: () => undefined };
      },
      panels: () => {
        addPopListener(() => heard.push("panels"));
        return { stop: () => undefined };
      },
    });
    await page.back();
    expect(heard).toEqual(["count", "url", "panels"]);
    syncs.stop();
  });

  it("keeps the statistics of older entries when a selection change on Back shows the panel again", async () => {
    const page = browser("?panel=stats&speriod=7d");
    const shownListeners = new Set<() => void>();
    const panelChanged = () => {
      for (const listener of shownListeners) listener();
    };
    const syncs = startAddressSyncs({
      addPopListener: page.addPopListener,
      url: () => ({ stop: page.addPopListener(panelChanged) }),
      panels: (traversals) =>
        startStatsAddressSync(
          {
            location: page.location,
            history: page.history,
            addPopListener: page.addPopListener,
            shown: () => true,
            traversals,
            subscribeShown: (listener) => {
              shownListeners.add(listener);
              return () => shownListeners.delete(listener);
            },
            loadStation: async () => "failed",
          },
          useStatsStore,
        ),
    });
    await settle();
    page.history.pushState(null, "", "/?panel=stats&speriod=7d&train=T");
    panelChanged();
    await settle();
    page.history.pushState(null, "", "/?panel=stats&speriod=7d");
    panelChanged();
    await settle();
    useStatsStore.getState().setPeriod({ kind: "days", count: 30 });
    await settle();
    await page.back();
    await page.back();
    expect(page.entries.slice(0, 2)).toEqual([
      "?panel=stats&speriod=7d",
      "?panel=stats&train=T&speriod=7d",
    ]);
    expect(useStatsStore.getState().period).toEqual({ kind: "days", count: 7 });
    syncs.stop();
  });
});
