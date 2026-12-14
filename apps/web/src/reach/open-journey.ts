import { apiFetch } from "../api-fetch.ts";
import { berlinLocalOf } from "../journeys/berlin-time.ts";
import { plannerStationOf } from "../journeys/planner-address.ts";
import { usePlannerStore } from "../journeys/planner-store.ts";
import { type FetchLike, fetchStation } from "../search/search-client.ts";
import { type StationSelection, usePlaceStore } from "../state/place-store.ts";
import { useAppStore } from "../state/store.ts";
import { type ReachOrigin, useReachStore } from "./store.ts";

const browserFetch: FetchLike = (input, init) => apiFetch(input, init);

/** The origin is known as long as the planner is open, also behind a card; another way into it has none. */
function rememberOrigin(origin: ReachOrigin): void {
  useReachStore.getState().setOrigin(origin);
  const stop = usePlannerStore.subscribe(({ open }) => {
    if (open) return;
    stop();
    useReachStore.getState().setOrigin(null);
  });
}

/** Back from the planner to the reach it was entered from; false when it was not entered from one. */
export function returnToReach(): boolean {
  const { origin, open } = useReachStore.getState();
  if (origin === null) return false;
  usePlannerStore.getState().setAside();
  open(origin.station.id, origin.minutes);
  usePlaceStore.getState().selectStation(origin.station);
  return true;
}

/**
 * Opens the planner with the journey to a reached station, leaving when the reach does and with every option at its
 * start, so the search is the one the reach was made from. False when the station did not load.
 */
export async function openReachJourney(
  toId: string,
  fetch: FetchLike = browserFetch,
): Promise<boolean> {
  const from: StationSelection | null = usePlaceStore.getState().station;
  const { answer, stationId, minutes } = useReachStore.getState();
  if (!(from && answer) || from.id !== stationId) return false;
  const to = await fetchStation(toId, { fetch });
  if (to.kind !== "ok") return false;
  if (usePlaceStore.getState().station?.id !== from.id) return true;
  const planner = usePlannerStore.getState();
  planner.reset();
  useAppStore.getState().select(null);
  usePlaceStore.getState().selectStation(null);
  planner.openPlanner();
  rememberOrigin({ station: from, minutes });
  planner.setFrom(plannerStationOf(from));
  planner.setTo(plannerStationOf(to.station));
  planner.setTime(berlinLocalOf(Date.parse(answer.departAt)));
  void planner.search();
  return true;
}
