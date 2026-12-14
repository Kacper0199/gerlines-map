import type { StoreApi } from "zustand";
import type { PlannerState, PlannerStation } from "./planner-store.ts";
import {
  CLOSED_PLANNER,
  PLANNER_CATEGORIES,
  PLANNER_PARAMS,
  type PlannerUrl,
  parsePlannerUrl,
  readablePlannerSearch,
  sameSearch,
  writePlannerUrl,
} from "./planner-url.ts";

export interface PlannerSyncEnvironment {
  readonly location: Pick<Location, "pathname" | "search" | "hash">;
  readonly history: Pick<History, "pushState" | "replaceState">;
  addPopListener(listener: () => void): () => void;
  /** The station, `not-found` when the API has no such station, `failed` when it could not answer now. */
  loadStation(id: string): Promise<PlannerStation | "not-found" | "failed">;
  /** Settles once the map's instant is known; a restored search waits for it, so it asks at the world's clock. */
  untilShown?(): Promise<void>;
  /** Hears that a station the address named (from, to or via) left it: unreadable, or no station the API knows. */
  onStationMissing?(): void;
}

const STATION_PARAMS: readonly string[] = [
  PLANNER_PARAMS.from,
  PLANNER_PARAMS.to,
  PLANNER_PARAMS.via,
];

/**
 * What the address should hold for this state: the search the results answer and the shown
 * journey, without `plan=1` while another panel holds the slot.
 */
export function addressFor(state: PlannerState): PlannerUrl {
  if (!state.searched) return state.open ? { ...CLOSED_PLANNER, open: true } : CLOSED_PLANNER;
  return {
    ...state.searched,
    open: state.open,
    order: state.order,
    selected: state.selectedId,
  };
}

function setAsideIn(planner: PlannerUrl): boolean {
  return !planner.open && planner.from !== null && planner.to !== null;
}

function same(a: PlannerUrl, b: PlannerUrl): boolean {
  return sameSearch(a, b) && a.selected === b.selected && a.order === b.order;
}

function loadEnd(
  environment: PlannerSyncEnvironment,
  id: string | null,
): Promise<PlannerStation | "not-found" | "failed" | null> {
  return id ? environment.loadStation(id) : Promise.resolve(null);
}

function stationOf(answer: PlannerStation | "not-found" | "failed" | null): PlannerStation | null {
  return typeof answer === "string" ? null : answer;
}

/** Handles an address that needs no new search (closed, or the shown search); true when done. */
function keepsSearch(state: PlannerState, wanted: PlannerUrl): boolean {
  if (!wanted.open) {
    if (!state.open) return true;
    if (setAsideIn(wanted)) state.setAside();
    else state.closePlanner();
    return true;
  }
  if (!(state.searched && sameSearch(state.searched, wanted))) return false;
  if (wanted.selected && wanted.selected !== state.selectedId) state.select(wanted.selected);
  if (wanted.order !== state.order) state.setOrder(wanted.order);
  if (!state.open) state.openPlanner();
  return true;
}

function fillForm(store: StoreApi<PlannerState>, wanted: PlannerUrl): void {
  const state = store.getState();
  state.openPlanner();
  state.setTime(wanted.time);
  state.setArriveBy(wanted.arriveBy);
  state.setOperator(wanted.operator ?? "");
  state.setViaStay(wanted.viaStay);
  state.setPreset(wanted.preset);
  state.setTransferBuffer(wanted.transferBuffer);
  state.setOrder(wanted.order);
  const categories: readonly string[] = wanted.categories ?? PLANNER_CATEGORIES;
  for (const category of PLANNER_CATEGORIES) {
    if (store.getState().categories.includes(category) !== categories.includes(category)) {
      store.getState().toggleCategory(category);
    }
  }
}

/**
 * Keeps the address and the planner in step (History API, D-057): opening, closing and each new
 * search are new history entries, picking another journey replaces the current one. A link or Back
 * and Forward restore the planner: the stations load by their stop place ids, the search runs
 * again and the named journey is shown when the search still finds it.
 */
export function startPlannerSync(
  environment: PlannerSyncEnvironment,
  store: StoreApi<PlannerState>,
): () => void {
  const { location, history } = environment;
  let applying = 0;
  let generation = 0;

  const write = (next: PlannerUrl, mode: "pushState" | "replaceState") => {
    const search = writePlannerUrl(location.search, next);
    if (search === location.search) return;
    history[mode](null, "", `${location.pathname}${search}${location.hash}`);
  };

  /** What the address names but the planner cannot read, or a station no lookup finds, leaves it in place of the entry. */
  const dropUnreadable = (missing: readonly string[] = []) => {
    const readable = readablePlannerSearch(location.search, missing);
    if (readable === location.search) return;
    const before = new URLSearchParams(location.search);
    const after = new URLSearchParams(readable);
    history.replaceState(null, "", `${location.pathname}${readable}${location.hash}`);
    if (STATION_PARAMS.some((name) => before.has(name) && !after.has(name))) {
      environment.onStationMissing?.();
    }
  };

  const restore = async (wanted: PlannerUrl) => {
    generation += 1;
    const mine = generation;
    applying += 1;
    try {
      fillForm(store, wanted);
      const answers = await Promise.all([
        loadEnd(environment, wanted.from),
        loadEnd(environment, wanted.to),
        loadEnd(environment, wanted.via),
      ]);
      if (mine !== generation) return;
      const names = [PLANNER_PARAMS.from, PLANNER_PARAMS.to, PLANNER_PARAMS.via];
      dropUnreadable(names.filter((_, i) => answers[i] === "not-found"));
      const [from, to, via] = answers.map(stationOf) as [
        PlannerStation | null,
        PlannerStation | null,
        PlannerStation | null,
      ];
      store.getState().setFrom(from);
      store.getState().setTo(to);
      store.getState().setVia(via);
      if (!(from && to)) {
        store.getState().clearResults();
        return;
      }
      await environment.untilShown?.();
      if (mine !== generation) return;
      await store.getState().search({ select: wanted.selected });
    } finally {
      applying -= 1;
    }
    const state = store.getState();
    if (mine === generation && state.searched) write(addressFor(state), "replaceState");
  };

  const apply = async () => {
    dropUnreadable();
    const wanted = parsePlannerUrl(location.search);
    if (keepsSearch(store.getState(), wanted)) {
      generation += 1;
      return;
    }
    await restore(wanted);
  };

  /** The planner opens on a search the address set aside, as after a reload with statistics shown. */
  const reopensAside = (state: PlannerState, previous: PlannerState): boolean => {
    if (!(state.open && !previous.open && state.searched === null)) return false;
    const aside = parsePlannerUrl(location.search);
    if (!setAsideIn(aside)) return false;
    const wanted = { ...aside, open: true };
    write(wanted, "pushState");
    void restore(wanted);
    return true;
  };

  const unsubscribe = store.subscribe((state, previous) => {
    if (applying > 0 || reopensAside(state, previous)) return;
    const next = addressFor(state);
    const before = addressFor(previous);
    if (same(next, before) || same(next, parsePlannerUrl(location.search))) return;
    write(next, sameSearch(next, before) ? "replaceState" : "pushState");
  });
  const removePop = environment.addPopListener(() => void apply());
  void apply();
  return () => {
    generation += 1;
    unsubscribe();
    removePop();
  };
}
