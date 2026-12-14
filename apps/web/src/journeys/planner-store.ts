import { JOURNEY_RELIABILITY_TRAINS_MAX } from "@gerlines/schema/constants";
import type {
  Journey,
  JourneysResponse,
  TrainReliability,
  TransitLeg,
} from "@gerlines/schema/journeys";
import type { AnswerSource } from "@gerlines/schema/sources";
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { apiFetch } from "../api-fetch.ts";
import type { FetchLike } from "../search/search-client.ts";
import { type PanelState, usePanelStore } from "../state/panel-store.ts";
import { useAppStore } from "../state/store.ts";
import { berlinInstantOf, berlinLocalOf } from "./berlin-time.ts";
import { mergeJourneys, type ReliabilityEntry, transitLegs } from "./journey-view.ts";
import {
  fetchJourneys,
  fetchReliability,
  type JourneyError,
  type JourneySearch,
  type JourneysFetch,
  type ReliabilityFetch,
  reliabilityKeyOf,
} from "./journeys-client.ts";
import { alternativesSearch, fittingLegs, legWindow, replaceLeg } from "./leg-swaps.ts";
import { plannedJourney } from "./planned-journey.ts";
import {
  CLOSED_PLANNER,
  PLANNER_CATEGORIES,
  type PlannerCategory,
  type PlannerPreset,
  type PlannerUrl,
  sameSearch,
  type TransferBuffer,
} from "./planner-url.ts";
import type { JourneyOrder } from "./reliable-order.ts";

export interface PlannerStation {
  readonly id: string;
  readonly name: string;
  /** The stop id journeys take: the DHID, else the station's own DELFI feed id. */
  readonly stopId: string | null;
  readonly lon: number;
  readonly lat: number;
}

export type FormProblem = "stations" | "same" | "via" | "noStopId" | "categories";

/** The direct trains that could replace one train of a journey, as the open list shows them. */
export interface LegAlternatives {
  readonly journeyId: string;
  readonly legIndex: number;
  readonly status: "loading" | "ready" | "error";
  readonly legs: readonly TransitLeg[];
}

export type ResultsState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: JourneyError }
  | {
      readonly status: "ready";
      readonly journeys: readonly Journey[];
      readonly earlierCursor: string | null;
      readonly laterCursor: string | null;
      readonly removed: number;
      readonly partial: boolean;
      /** The sources of the realtime on the legs, and whether it could be read. */
      readonly liveSources: readonly AnswerSource[];
      readonly liveUnavailable: boolean;
      readonly paging: "earlier" | "later" | null;
      readonly pageError: JourneyError | null;
    };

export interface PlannerState {
  /** The planner holds the shared slot, or waits in it while a train or station card is shown. */
  readonly open: boolean;
  readonly from: PlannerStation | null;
  readonly to: PlannerStation | null;
  /** Berlin wall clock `YYYY-MM-DDTHH:mm`; null means now. */
  readonly time: string | null;
  readonly arriveBy: boolean;
  readonly categories: readonly PlannerCategory[];
  readonly operator: string;
  readonly via: PlannerStation | null;
  /** Minutes to stay at the stop on the way at least; 0 lets the journey stay in the train. */
  readonly viaStay: number;
  readonly preset: PlannerPreset;
  readonly transferBuffer: TransferBuffer;
  readonly order: JourneyOrder;
  readonly problem: FormProblem | null;
  readonly results: ResultsState;
  /** The search the results answer, as the address writes it. */
  readonly searched: PlannerUrl | null;
  readonly selectedId: string | null;
  readonly reliability: ReadonlyMap<string, ReliabilityEntry>;
  readonly alternatives: LegAlternatives | null;
  /** The journeys as the router found them, of those whose train the visitor swapped. */
  readonly originals: ReadonlyMap<string, Journey>;
  /** Counts the searches the visitor asked for, which bring the results into view; a refresh leaves the view. */
  readonly reveals: number;
  /** The leg of the shown journey under the pointer, whose line stands out on the map. */
  readonly hoveredLeg: number | null;
  openPlanner(): void;
  /** Closes the planner for good: the results and the search they answer go, the form stays. */
  closePlanner(): void;
  /** Leaves the slot but keeps the search and its results, as when another panel takes the slot. */
  setAside(): void;
  setFrom(station: PlannerStation | null): void;
  setTo(station: PlannerStation | null): void;
  swap(): void;
  setTime(time: string | null): void;
  setArriveBy(arriveBy: boolean): void;
  toggleCategory(category: PlannerCategory): void;
  setOperator(operator: string): void;
  setVia(via: PlannerStation | null): void;
  setViaStay(minutes: number): void;
  setPreset(preset: PlannerPreset): void;
  setTransferBuffer(minutes: TransferBuffer): void;
  setOrder(order: JourneyOrder): void;
  search(options?: { readonly select?: string | null; readonly reveal?: boolean }): Promise<void>;
  /** Searches again after a changed option, when a search was run before; the view stays where it is. */
  refresh(): Promise<void>;
  /** Reads the realtime of the shown journeys again for the map's instant; no row comes, goes or moves. */
  renew(): Promise<void>;
  /** Looks for direct trains that could replace the train of one leg and still reach the trains around it. */
  findAlternatives(journeyId: string, legIndex: number): Promise<void>;
  closeAlternatives(): void;
  /** Puts an offered train into the journey of the open list. */
  takeAlternative(leg: TransitLeg): void;
  /** The journey as the router found it. */
  restoreJourney(id: string): void;
  setHoveredLeg(index: number | null): void;
  page(direction: "earlier" | "later"): Promise<void>;
  /** Every kind of train and any operator, then the search again. */
  widen(): Promise<void>;
  select(id: string | null): void;
  /** Drops the results and the search they answer; the form stays. */
  clearResults(): void;
  reset(): void;
}

export interface PlannerDependencies {
  readonly fetch: FetchLike;
  readonly panel: StoreApi<PanelState>;
  /** Waits out a busy answer before the one retry; ends early when the signal aborts. */
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** The instant the map shows (live, replay or playback); null until the first trains are there. */
  readonly shownAt?: () => number | null;
}

/** How long the planner waits for punctuality before it says that it is not available. */
export const RELIABILITY_WAIT_MS = 12_000;

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/** The longest wait the planner accepts before its one retry of a busy answer. */
export const BUSY_RETRY_WAIT_MAX_S = 5;

function waitFor(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** Whether the planner holds the shared slot or waits for a card to close. */
export function plannerHeld(slot: Pick<PanelState, "active" | "returnTo">): boolean {
  return slot.active === "journeys" || slot.returnTo === "journeys";
}

const IDLE: ResultsState = { status: "idle" };

const INITIAL = {
  open: false,
  from: null,
  to: null,
  time: null,
  arriveBy: false,
  categories: [...PLANNER_CATEGORIES],
  operator: "",
  via: null,
  viaStay: 0,
  preset: "all",
  transferBuffer: 0,
  order: "departure",
  problem: null,
  results: IDLE,
  searched: null,
  selectedId: null,
  reliability: new Map<string, ReliabilityEntry>(),
  alternatives: null,
  originals: new Map<string, Journey>(),
  reveals: 0,
  hoveredLeg: null,
} as const;

/** The kinds of train the regional preset leaves out (apps/api/src/journeys/presets.ts). */
const REGIONAL_LEAVES_OUT: ReadonlySet<string> = new Set(["hsr", "ld", "night"]);

function problemOf(state: PlannerState): FormProblem | null {
  if (!(state.from && state.to)) return "stations";
  if (state.from.id === state.to.id) return "same";
  if (state.via && (state.via.id === state.from.id || state.via.id === state.to.id)) return "via";
  if (!(state.from.stopId && state.to.stopId)) return "noStopId";
  if (state.via && !state.via.stopId) return "noStopId";
  const usable =
    state.preset === "regional"
      ? state.categories.filter((category) => !REGIONAL_LEAVES_OUT.has(category))
      : state.categories;
  return usable.length === 0 ? "categories" : null;
}

function chosenCategories(categories: readonly PlannerCategory[]): PlannerCategory[] | null {
  const ordered = PLANNER_CATEGORIES.filter((category) => categories.includes(category));
  return ordered.length === PLANNER_CATEGORIES.length ? null : ordered;
}

/** The address of the search the form would run now. */
export function addressOf(state: PlannerState): PlannerUrl {
  const operator = state.operator.trim();
  return {
    ...CLOSED_PLANNER,
    open: true,
    from: state.from?.id ?? null,
    to: state.to?.id ?? null,
    time: state.time,
    arriveBy: state.arriveBy,
    categories: chosenCategories(state.categories),
    operator: operator === "" ? null : operator,
    via: state.via?.id ?? null,
    viaStay: state.via ? state.viaStay : 0,
    preset: state.preset,
    transferBuffer: state.transferBuffer,
  };
}

/** Whether the shown results answer another search than the one the form holds now. */
export function formChanged(state: PlannerState): boolean {
  return !(state.searched && sameSearch({ ...state.searched, open: true }, addressOf(state)));
}

/** `shown` is the instant a search for now departs at, `at` the one its realtime is known at. */
function searchOf(
  state: PlannerState,
  shown: number | null,
  cursor?: string,
  at: number | null = shown,
): JourneySearch {
  const instant = state.time === null ? shown : berlinInstantOf(state.time);
  const address = addressOf(state);
  return {
    from: state.from?.stopId ?? "",
    to: state.to?.stopId ?? "",
    time: isoOf(instant),
    at: isoOf(at),
    arriveBy: state.arriveBy,
    categories: address.categories,
    operator: address.operator,
    via: state.via?.stopId ?? null,
    viaStay: address.viaStay,
    preset: state.preset,
    transferBuffer: state.transferBuffer,
    cursor,
  };
}

function unavailableEntry(key: string): TrainReliability {
  const [category, number, ...operator] = key.split("~");
  return {
    status: "missing",
    category: category as TrainReliability["category"],
    number: number as string,
    operator: operator.length > 0 ? operator.join("~") : null,
    reason: "unavailable",
  };
}

/** A train is asked for when nothing is held or the last answer was only a passing failure. */
function needsReliability(entry: ReliabilityEntry | undefined): boolean {
  return entry === undefined || (entry.status === "missing" && entry.reason === "unavailable");
}

/** The trains of the journeys whose punctuality is not held yet, each once. */
function keysToAsk(
  journeys: readonly Journey[],
  known: ReadonlyMap<string, ReliabilityEntry>,
): string[] {
  const keys = journeys.flatMap(transitLegs).map(reliabilityKeyOf);
  return [
    ...new Set(
      keys.filter((key): key is string => key !== null && needsReliability(known.get(key))),
    ),
  ];
}

function isoOf(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString();
}

/** When a search would have to start to find the journey again: its first train as planned, less the walk to it. */
function plannedStart(journey: Journey): string {
  let walkS = 0;
  for (const leg of journey.legs) {
    if (leg.kind === "transit") {
      return new Date(Date.parse(leg.scheduledDeparture) - walkS * 1_000).toISOString();
    }
    walkS += leg.durationS;
  }
  return journey.departure;
}

type ReadyResults = Extract<ResultsState, { status: "ready" }>;

function liveOf(response: JourneysResponse): Pick<ReadyResults, "liveSources" | "liveUnavailable"> {
  return {
    liveSources: (response.sources ?? []).filter(({ role }) => role === "observations"),
    liveUnavailable: response.realtime?.state === "unavailable",
  };
}

function resultsOf(response: JourneysResponse): ReadyResults {
  return {
    status: "ready",
    journeys: mergeJourneys([], response.journeys),
    earlierCursor: response.earlierCursor,
    laterCursor: response.laterCursor,
    removed: response.removedByFilter,
    partial: response.partial,
    ...liveOf(response),
    paging: null,
    pageError: null,
  };
}

function legIn(
  results: ResultsState,
  journeyId: string,
  legIndex: number,
): { readonly journey: Journey; readonly leg: TransitLeg } | null {
  if (results.status !== "ready") return null;
  const journey = results.journeys.find((item) => item.id === journeyId);
  const leg = journey?.legs[legIndex];
  return journey && leg?.kind === "transit" ? { journey, leg } : null;
}

/** The shown results with an earlier or later page added; only that side's cursor moves. */
function withPage(
  current: ReadyResults,
  direction: "earlier" | "later",
  response: JourneysResponse,
): ReadyResults {
  return {
    ...current,
    journeys: mergeJourneys(current.journeys, response.journeys),
    earlierCursor: direction === "earlier" ? response.earlierCursor : current.earlierCursor,
    laterCursor: direction === "later" ? response.laterCursor : current.laterCursor,
    removed: current.removed + response.removedByFilter,
    partial: current.partial || response.partial,
    liveSources: [...current.liveSources, ...liveOf(response).liveSources],
    liveUnavailable: current.liveUnavailable || liveOf(response).liveUnavailable,
    paging: null,
    pageError: null,
  };
}

/** The shown journeys with what is known now, each in its place; a journey with a swapped train stays as it is. */
function renewed(
  current: ReadyResults,
  answers: readonly JourneysResponse[],
  swapped: ReadonlyMap<string, Journey>,
): ReadyResults {
  const fresh = new Map(
    answers.flatMap(({ journeys }) => journeys).map((journey) => [journey.id, journey]),
  );
  const kept = current.journeys.filter(({ id }) => swapped.has(id) || !fresh.has(id));
  const keptIds = new Set(kept.flatMap(transitLegs).map(({ live }) => live?.sourceId));
  const liveSources = answers.flatMap((answer) => liveOf(answer).liveSources);
  const answered = new Set(liveSources.map(({ id }) => id));
  return {
    ...current,
    journeys: current.journeys.map((journey) =>
      swapped.has(journey.id) ? journey : (fresh.get(journey.id) ?? journey),
    ),
    liveSources: [
      ...liveSources,
      ...current.liveSources.filter(({ id }) => keptIds.has(id) && !answered.has(id)),
    ],
    liveUnavailable: false,
  };
}

function pageCursor(results: ResultsState, direction: "earlier" | "later"): string | null {
  if (results.status !== "ready" || results.paging) return null;
  return direction === "earlier" ? results.earlierCursor : results.laterCursor;
}

/**
 * The planner's state and its requests; the newest search wins over answers to older ones, and its
 * request ends the one before, which would otherwise keep one of the few journeys requests the API
 * lets a client have in flight.
 */
export function createPlannerStore({
  fetch,
  panel,
  wait = waitFor,
  shownAt = () => null,
}: PlannerDependencies): UseBoundStore<StoreApi<PlannerState>> {
  let generation = 0;
  let lastSearch: PlannerState | null = null;
  let lastShown: number | null = null;
  let knownAt: number | null = null;
  let renewal: AbortController | null = null;
  let settingAside = false;
  let request: AbortController | null = null;
  let alternativesRequest: AbortController | null = null;
  let reliabilityDay: string | null = null;

  /** The map's instant in whole steps, so the same minute or hour asks the same question. */
  const shownStep = (stepMs: number): number | null => {
    const shown = shownAt();
    return shown === null ? null : Math.floor(shown / stepMs) * stepMs;
  };
  const stopAlternatives = () => {
    alternativesRequest?.abort();
    alternativesRequest = null;
  };

  const supersede = (): AbortSignal => {
    renewal?.abort();
    request?.abort();
    request = new AbortController();
    return request.signal;
  };
  const stopRequest = () => {
    renewal?.abort();
    request?.abort();
    request = null;
    stopAlternatives();
  };

  /**
   * The journeys of a search, or null once a newer request superseded it. An answer that this
   * client is busy (too many of its requests in flight) is waited out once, as the API asks, and
   * asked again; a second busy answer is shown.
   */
  const ask = async (search: JourneySearch, signal: AbortSignal): Promise<JourneysFetch | null> => {
    try {
      const answer = await fetchJourneys(search, { fetch, signal });
      if (answer.kind !== "error" || answer.retryAfterS === undefined) return answer;
      await wait(Math.min(answer.retryAfterS, BUSY_RETRY_WAIT_MAX_S) * 1_000, signal);
      if (signal.aborted) return null;
      return await fetchJourneys(search, { fetch, signal });
    } catch (error) {
      if (signal.aborted) return null;
      throw error;
    }
  };

  /** The answers with realtime to a search asked again; a journey of another page is asked for by its own start. */
  const askAgain = async (
    search: JourneySearch,
    selected: Journey | null,
    signal: AbortSignal,
  ): Promise<JourneysResponse[]> => {
    const first = await ask(search, signal);
    if (first?.kind !== "ok") return [];
    const answers = [first.response];
    if (selected && !first.response.journeys.some(({ id }) => id === selected.id)) {
      const time = plannedStart(selected);
      const own = await ask({ ...search, time, arriveBy: false }, signal);
      if (own?.kind === "ok") answers.push(own.response);
    }
    return answers.filter(({ realtime }) => realtime?.state !== "unavailable");
  };

  const store = create<PlannerState>()((set, get) => {
    const writeReliability = (keys: readonly string[], answer: ReliabilityFetch) => {
      const next = new Map(get().reliability);
      keys.forEach((key, index) => {
        const train = answer.kind === "ok" ? answer.response.trains[index] : undefined;
        next.set(key, train ?? unavailableEntry(key));
      });
      set({ reliability: next });
    };

    /** The Berlin day the ratings end with; those of another day go. */
    const keepDay = (at: number | null): string | null => {
      const day = at === null ? null : berlinLocalOf(at).slice(0, 10);
      if (day !== reliabilityDay) {
        reliabilityDay = day;
        set({ reliability: new Map() });
      }
      return day;
    };

    /** Punctuality is keyed by train, so an answer is kept even after a newer search started. */
    const loadReliability = async (journeys: readonly Journey[]) => {
      const at = shownStep(HOUR_MS);
      const day = keepDay(at);
      const known = get().reliability;
      const keys = keysToAsk(journeys, known);
      const loading = new Map(known);
      for (const key of keys) loading.set(key, { status: "loading" });
      set({ reliability: loading });
      for (let start = 0; start < keys.length; start += JOURNEY_RELIABILITY_TRAINS_MAX) {
        const group = keys.slice(start, start + JOURNEY_RELIABILITY_TRAINS_MAX);
        const answer = await fetchReliability(group, {
          fetch,
          signal: AbortSignal.timeout(RELIABILITY_WAIT_MS),
          at: isoOf(at),
        });
        if (day !== reliabilityDay) return;
        writeReliability(group, answer);
      }
    };

    const replaceJourney = (next: Journey) => {
      const { results } = get();
      if (results.status !== "ready") return;
      set({
        results: {
          ...results,
          journeys: results.journeys.map((journey) => (journey.id === next.id ? next : journey)),
        },
      });
    };

    /**
     * Whether the map went back before the instant the rows are known at. What was known only later then leaves every
     * row, also the swapped ones and the open list.
     */
    const wentBack = (results: ReadyResults, at: number | null): boolean => {
      if (at === null || knownAt === null || at >= knownAt) return false;
      knownAt = at;
      stopAlternatives();
      set({
        alternatives: null,
        originals: new Map(
          [...get().originals].map(([id, journey]) => [id, plannedJourney(journey)]),
        ),
        results: { ...results, journeys: results.journeys.map(plannedJourney), liveSources: [] },
      });
      return true;
    };

    return {
      ...INITIAL,
      openPlanner: () => {
        if (!plannerHeld(panel.getState())) panel.getState().open("journeys");
      },
      closePlanner: () => panel.getState().close("journeys"),
      setAside: () => {
        settingAside = true;
        try {
          panel.getState().close("journeys");
        } finally {
          settingAside = false;
        }
      },
      setFrom: (from) => set({ from, problem: null }),
      setTo: (to) => set({ to, problem: null }),
      swap: () => set((state) => ({ from: state.to, to: state.from, problem: null })),
      setTime: (time) => set({ time }),
      setArriveBy: (arriveBy) => set({ arriveBy }),
      toggleCategory: (category) =>
        set((state) => ({
          problem: null,
          categories: state.categories.includes(category)
            ? state.categories.filter((item) => item !== category)
            : PLANNER_CATEGORIES.filter(
                (item) => item === category || state.categories.includes(item),
              ),
        })),
      setOperator: (operator) => set({ operator }),
      setVia: (via) => set({ via, problem: null, ...(via ? {} : { viaStay: 0 }) }),
      setViaStay: (viaStay) => set({ viaStay }),
      setPreset: (preset) => set({ preset, problem: null }),
      setTransferBuffer: (transferBuffer) => set({ transferBuffer }),
      setOrder: (order) => set({ order }),
      setHoveredLeg: (hoveredLeg) => set({ hoveredLeg }),

      refresh() {
        const { searched, selectedId } = get();
        if (searched === null) return Promise.resolve();
        return get().search({ select: selectedId, reveal: false });
      },

      async search({ select = null, reveal = true } = {}) {
        const state = get();
        const problem = problemOf(state);
        if (problem) {
          set({ problem });
          return;
        }
        generation += 1;
        const mine = generation;
        lastSearch = state;
        lastShown = shownStep(MINUTE_MS);
        knownAt = lastShown;
        stopAlternatives();
        const signal = supersede();
        set({
          problem: null,
          alternatives: null,
          originals: new Map(),
          reveals: state.reveals + (reveal ? 1 : 0),
          results: { status: "loading" },
          searched: addressOf(state),
          selectedId: null,
        });
        const answer = await ask(searchOf(state, lastShown), signal);
        if (answer === null || mine !== generation) return;
        if (answer.kind === "error") {
          set({ results: { status: "error", error: answer.error } });
          return;
        }
        const results = resultsOf(answer.response);
        const selected = results.journeys.find((journey) => journey.id === select);
        set({ results, selectedId: (selected ?? results.journeys[0])?.id ?? null });
        await loadReliability(results.journeys);
      },

      async renew() {
        const { results } = get();
        if (!lastSearch || results.status !== "ready" || results.paging) return;
        const mine = generation;
        const at = shownStep(MINUTE_MS);
        lastShown ??= at;
        const back = wentBack(results, at);
        renewal?.abort();
        renewal = new AbortController();
        const { signal } = renewal;
        const search = searchOf(lastSearch, lastShown, undefined, at);
        const answers = await askAgain(search, selectedJourney(get()), signal);
        const current = get().results;
        if (signal.aborted || mine !== generation || current.status !== "ready") return;
        if (answers.length === 0) {
          if (back) set({ results: { ...current, liveUnavailable: true } });
          return;
        }
        knownAt = at;
        set({ results: renewed(current, answers, get().originals) });
      },

      async page(direction) {
        const results = get().results;
        const cursor = pageCursor(results, direction);
        if (!(cursor && lastSearch) || results.status !== "ready") return;
        const mine = generation;
        const signal = supersede();
        set({ results: { ...results, paging: direction, pageError: null } });
        const answer = await ask(searchOf(lastSearch, lastShown, cursor, knownAt), signal);
        const current = get().results;
        if (answer === null || mine !== generation || current.status !== "ready") return;
        if (answer.kind === "error") {
          set({ results: { ...current, paging: null, pageError: answer.error } });
          return;
        }
        const { originals } = get();
        const response = {
          ...answer.response,
          journeys: answer.response.journeys.filter((journey) => !originals.has(journey.id)),
        };
        set({ results: withPage(current, direction, response) });
        await loadReliability(response.journeys);
      },

      async findAlternatives(journeyId, legIndex) {
        const found = legIn(get().results, journeyId, legIndex);
        if (!(found && lastSearch)) return;
        const { journey, leg } = found;
        stopAlternatives();
        const controller = new AbortController();
        alternativesRequest = controller;
        const open = { journeyId, legIndex, legs: [] } as const;
        set({ alternatives: { ...open, status: "loading" } });
        const window = legWindow(journey, legIndex, lastSearch.transferBuffer);
        const search = alternativesSearch(
          searchOf(lastSearch, lastShown, undefined, knownAt),
          leg,
          window,
        );
        const answer = search ? await ask(search, controller.signal) : null;
        if (controller.signal.aborted) return;
        if (answer?.kind === "error") {
          set({ alternatives: { ...open, status: "error" } });
          return;
        }
        const legs = fittingLegs(answer?.response.journeys ?? [], leg, window);
        set({ alternatives: { ...open, status: "ready", legs } });
      },

      closeAlternatives: () => {
        stopAlternatives();
        set({ alternatives: null });
      },

      takeAlternative: (leg) => {
        const { alternatives, results, originals } = get();
        if (!alternatives || results.status !== "ready") return;
        const journey = results.journeys.find((item) => item.id === alternatives.journeyId);
        if (!journey) return;
        const next = replaceLeg(journey, alternatives.legIndex, leg);
        set({
          alternatives: null,
          originals: originals.has(journey.id)
            ? originals
            : new Map(originals).set(journey.id, journey),
        });
        replaceJourney(next);
        void loadReliability([next]);
      },

      restoreJourney: (id) => {
        const original = get().originals.get(id);
        if (!original) return;
        const originals = new Map(get().originals);
        originals.delete(id);
        set({ originals, alternatives: null });
        replaceJourney(original);
      },

      widen() {
        set({ categories: [...PLANNER_CATEGORIES], operator: "", preset: "all" });
        return get().search();
      },

      select: (selectedId) => {
        if (selectedId !== get().selectedId) get().closeAlternatives();
        set({ selectedId, hoveredLeg: null });
      },
      clearResults: () => {
        generation += 1;
        lastSearch = null;
        stopRequest();
        set({
          results: IDLE,
          searched: null,
          selectedId: null,
          problem: null,
          alternatives: null,
          originals: new Map(),
        });
      },
      reset: () => {
        generation += 1;
        lastSearch = null;
        stopRequest();
        panel.getState().close("journeys");
        reliabilityDay = null;
        set({ ...INITIAL, reliability: new Map(), originals: new Map() });
      },
    };
  });

  /** Another panel in the slot sets the planner aside with its search; an empty slot closes it. */
  const follow = (slot: PanelState) => {
    const held = plannerHeld(slot);
    if (held === store.getState().open) return;
    if (held || settingAside || slot.active !== null) {
      store.setState({ open: held });
      return;
    }
    generation += 1;
    stopRequest();
    store.setState({
      open: false,
      selectedId: null,
      results: IDLE,
      searched: null,
      problem: null,
      alternatives: null,
      originals: new Map(),
    });
  };
  panel.subscribe(follow);
  follow(panel.getState());
  return store;
}

const browserFetch: FetchLike = (input, init) => apiFetch(input, init);

export const usePlannerStore = createPlannerStore({
  fetch: browserFetch,
  panel: usePanelStore,
  shownAt: () => useAppStore.getState().status.dataTimeMs ?? null,
});

export function selectedJourney(state: PlannerState): Journey | null {
  if (state.results.status !== "ready" || state.selectedId === null) return null;
  return state.results.journeys.find((journey) => journey.id === state.selectedId) ?? null;
}
