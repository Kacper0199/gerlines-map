import { StatsLineName, StatsTrainNumber } from "@gerlines/schema/stats";
import type { StoreApi } from "zustand";
import type { StatsArea } from "./area.ts";
import { markAddressedPeriod } from "./future-period.ts";
import { FIRST_MONTH, type PeriodChoice, validateRange } from "./periods.ts";
import { STATS_VIEWS, type StatsPanelView, type StatsState } from "./store.ts";

/** The view, period and area of the statistics panel in the address, beside `panel=stats`; a Land is `land=`. */
export const STATS_PARAMS = {
  view: "sview",
  period: "speriod",
  station: "sstation",
  line: "sline",
  train: "strain",
} as const;

const OWN: ReadonlySet<string> = new Set(Object.values(STATS_PARAMS));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MONTH = /^(\d{4})-(\d{2})$/;
const RANGE = /^(\d{4}-\d{2}-\d{2}),(\d{4}-\d{2}-\d{2})$/;

/** A station by its id alone: its name comes from a lookup. */
export type AddressArea =
  | { readonly kind: "station"; readonly id: string }
  | Extract<StatsArea, { kind: "line" | "train" }>;

export interface StatsAddress {
  readonly view: StatsPanelView;
  readonly period: PeriodChoice;
  readonly area: AddressArea | null;
}

function periodOf(text: string | null): PeriodChoice {
  if (text === "7d" || text === "30d") return { kind: "days", count: text === "7d" ? 7 : 30 };
  const month = text === null ? null : MONTH.exec(text);
  if (month) {
    const [year, number] = [Number(month[1]), Number(month[2])];
    const index = year * 12 + number;
    const valid = number >= 1 && number <= 12 && index >= FIRST_MONTH.year * 12 + FIRST_MONTH.month;
    return valid ? { kind: "month", year, month: number } : { kind: "today" };
  }
  const range = text === null ? null : RANGE.exec(text);
  if (range?.[1] && range[2] && validateRange(range[1], range[2]).ok) {
    return { kind: "custom", from: range[1], to: range[2] };
  }
  return { kind: "today" };
}

function areaOf(params: URLSearchParams): AddressArea | null {
  const id = params.get(STATS_PARAMS.station)?.trim().toLowerCase() ?? "";
  if (UUID.test(id)) return { kind: "station", id };
  const line = StatsLineName.safeParse(params.get(STATS_PARAMS.line));
  if (line.success) return { kind: "line", name: line.data };
  const train = StatsTrainNumber.safeParse(params.get(STATS_PARAMS.train));
  return train.success ? { kind: "train", number: train.data } : null;
}

export function parseStatsAddress(search: string): StatsAddress {
  const params = new URLSearchParams(search);
  const view = params.get(STATS_PARAMS.view);
  return {
    view: STATS_VIEWS.find((known) => known === view) ?? "history",
    period: periodOf(params.get(STATS_PARAMS.period)),
    area: areaOf(params),
  };
}

function periodText(period: PeriodChoice): string | null {
  switch (period.kind) {
    case "today":
      return null;
    case "days":
      return `${period.count}d`;
    case "month":
      return `${period.year}-${String(period.month).padStart(2, "0")}`;
    case "custom":
      return `${period.from},${period.to}`;
  }
}

function areaPart(area: StatsArea | AddressArea | null): [string, string] | null {
  switch (area?.kind) {
    case "station":
      return [STATS_PARAMS.station, area.id];
    case "line":
      return [STATS_PARAMS.line, area.name];
    case "train":
      return [STATS_PARAMS.train, area.number];
    default:
      return null;
  }
}

/**
 * The address search with the statistics written in, or taken out for null; every other parameter stays in place. The
 * area goes in only with the view that shows it: Outlook and Track record are of all of Germany.
 */
export function writeStatsAddress(
  search: string,
  shown: {
    view: StatsPanelView;
    period: PeriodChoice;
    area: StatsArea | AddressArea | null;
  } | null,
): string {
  const parts = search
    .replace(/^\?/, "")
    .split("&")
    .filter((part) => part !== "" && !OWN.has(part.split("=")[0] ?? ""));
  const own: [string, string | null][] =
    shown === null
      ? []
      : [
          [STATS_PARAMS.view, shown.view === "history" ? null : shown.view],
          [STATS_PARAMS.period, periodText(shown.period)],
          areaPart(shown.view === "history" ? shown.area : null) ?? ["", null],
        ];
  for (const [name, value] of own) {
    if (value !== null) parts.push(`${name}=${encodeURIComponent(value).replaceAll("%2C", ",")}`);
  }
  return parts.length === 0 ? "" : `?${parts.join("&")}`;
}

const named = (search: string) => new URLSearchParams(search).get("panel") === "stats";

export interface StatsAddressEnvironment {
  readonly location: Pick<Location, "pathname" | "search" | "hash">;
  readonly history: Pick<History, "pushState" | "replaceState">;
  addPopListener(listener: () => void): () => void;
  /** Statistics hold the panel slot, or wait under a train or station card. */
  shown(): boolean;
  /**
   * Counts Back and Forward steps, counted before any other sync hears them: a write queued between listeners then reads
   * the entry instead of overwriting it.
   */
  traversals(): number;
  subscribeShown(listener: () => void): () => void;
  /** The station, `not-found` when the API has no such station, `failed` when it could not answer now. */
  loadStation(
    id: string,
  ): Promise<{ readonly id: string; readonly name: string } | "not-found" | "failed">;
}

/**
 * Keeps the view, period and area of the statistics in the entry that shows them: a link and Back restore them, each
 * change replaces the entry, and they leave the address with the panel. Writes wait for the panel sync, which makes
 * the entry of an opened or closed panel first.
 */
export function startStatsAddressSync(
  environment: StatsAddressEnvironment,
  store: StoreApi<StatsState>,
): { stop(): void } {
  const { location, history } = environment;
  let waitingFor: string | null = null;
  let scheduled = false;

  /** The Back and Forward steps this sync has applied. */
  let applied = environment.traversals();

  const write = () => {
    scheduled = false;
    if (environment.traversals() !== applied) {
      apply();
      return;
    }
    const state = store.getState();
    const area =
      waitingFor !== null && state.kind === "station" && state.area === null
        ? ({ kind: "station", id: waitingFor } as const)
        : state.area;
    const search = writeStatsAddress(
      location.search,
      environment.shown() ? { view: state.view, period: state.period, area } : null,
    );
    if (search !== location.search) {
      history.replaceState(null, "", `${location.pathname}${search}${location.hash}`);
    }
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(write);
  };

  const restoreStation = async (id: string) => {
    waitingFor = id;
    const station = await environment.loadStation(id);
    if (waitingFor !== id || station === "failed") return;
    waitingFor = null;
    const state = store.getState();
    if (station !== "not-found" && state.kind === "station" && state.area === null) {
      state.setArea({ kind: "station", id: station.id, name: station.name });
    }
    schedule();
  };

  /** The area an entry names; without one and without a Land it is all of Germany, and a Land is the Land sync's. */
  const applyArea = (area: AddressArea | null, land: boolean) => {
    const state = store.getState();
    if (area?.kind === "station") {
      if (state.area?.kind === "station" && state.area.id === area.id) return;
      store.setState({ kind: "station", area: null });
      void restoreStation(area.id);
    } else if (area !== null) {
      state.setArea(area);
    } else if (!land && state.area?.kind !== "network") {
      state.setKind("network");
    }
  };

  const apply = () => {
    applied = environment.traversals();
    if (!named(location.search)) {
      waitingFor = null;
      schedule();
      return;
    }
    const wanted = parseStatsAddress(location.search);
    const state = store.getState();
    state.setView(wanted.view);
    state.setPeriod(wanted.period);
    markAddressedPeriod(wanted.period);
    waitingFor = null;
    applyArea(wanted.area, new URLSearchParams(location.search).has("land"));
    schedule();
  };

  const stopStore = store.subscribe(schedule);
  const stopShown = environment.subscribeShown(schedule);
  const removePop = environment.addPopListener(apply);
  apply();
  if (!named(location.search)) write();
  return {
    stop() {
      stopStore();
      stopShown();
      removePop();
    },
  };
}
