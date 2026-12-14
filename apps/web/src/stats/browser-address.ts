import { apiFetch } from "../api-fetch.ts";
import { fetchStation } from "../search/search-client.ts";
import { usePanelStore } from "../state/panel-store.ts";
import { startStatsAddressSync } from "./stats-address.ts";
import { useStatsStore } from "./store.ts";

const shown = () => {
  const { active, returnTo } = usePanelStore.getState();
  return (active ?? returnTo) === "stats";
};

/** The statistics address over the window and the stores, started with the panel history once the map is mounted. */
export function browserStatsAddress(traversals: () => number): { stop(): void } {
  return startStatsAddressSync(
    {
      location: window.location,
      history: window.history,
      addPopListener: (listener) => {
        window.addEventListener("popstate", listener);
        return () => window.removeEventListener("popstate", listener);
      },
      shown,
      traversals,
      subscribeShown: (listener) => usePanelStore.subscribe(listener),
      loadStation: async (id) => {
        const answer = await fetchStation(id, {
          fetch: (input, init) => apiFetch(input, init),
          followRedirect: true,
        });
        if (answer.kind === "ok") return { id: answer.station.id, name: answer.station.name };
        return answer.kind === "not-found" ? "not-found" : "failed";
      },
    },
    useStatsStore,
  );
}
