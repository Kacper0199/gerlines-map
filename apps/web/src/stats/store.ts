import { create } from "zustand";
import { usePanelStore } from "../state/panel-store.ts";
import type { AreaKind, StatsArea } from "./area.ts";
import type { PeriodChoice } from "./periods.ts";

/** What the panel shows: the figures of past days, the outlook, or how the forecasts did. */
export const STATS_VIEWS = ["history", "outlook", "record"] as const;
export type StatsPanelView = (typeof STATS_VIEWS)[number];

export interface StatsState {
  readonly view: StatsPanelView;
  /** The tab picked in the area selector; `area` follows once it is complete. */
  readonly kind: AreaKind;
  /** The area on show, null while the picked kind still waits for its station, line or train. */
  readonly area: StatsArea | null;
  readonly period: PeriodChoice;
  readonly tables: boolean;
  /** The last finished area of each kind, so choosing a kind again brings its station, line, train or state back. */
  readonly recent: Readonly<Partial<Record<AreaKind, StatsArea>>>;
  setView(view: StatsPanelView): void;
  /** Opens or closes the panel through the shell's active-panel field. */
  setOpen(open: boolean): void;
  setKind(kind: AreaKind): void;
  setArea(area: StatsArea): void;
  setPeriod(period: PeriodChoice): void;
  setTables(tables: boolean): void;
}

type StateFields = Pick<StatsState, "view" | "kind" | "area" | "period" | "tables" | "recent">;

export function initialStatsState(): StateFields {
  return {
    view: "history",
    kind: "network",
    area: { kind: "network" },
    period: { kind: "today" },
    tables: false,
    recent: {},
  };
}

export const useStatsStore = create<StatsState>()((set, get) => ({
  ...initialStatsState(),
  setView: (view) => set({ view }),
  setOpen: (open) => {
    const panels = usePanelStore.getState();
    if (open) panels.open("stats");
    else panels.close("stats");
  },
  setKind: (kind) => {
    const { area, recent } = get();
    const held = area?.kind === kind ? area : (recent[kind] ?? null);
    set({ kind, area: kind === "network" ? { kind } : held });
  },
  setArea: (area) => set({ kind: area.kind, area, recent: { ...get().recent, [area.kind]: area } }),
  setPeriod: (period) => set({ period }),
  setTables: (tables) => set({ tables }),
}));

const holds = (state: { active: string | null; returnTo: string | null }) =>
  state.active === "stats" || state.returnTo === "stats";

/** A Land left standing would bring its focus back when the panel opens again, so leaving the slot for good forgets it. */
usePanelStore.subscribe((next, previous) => {
  if (!holds(previous) || holds(next)) return;
  const { area } = useStatsStore.getState();
  const { land: _forgotten, ...recent } = useStatsStore.getState().recent;
  if (area?.kind === "land") {
    useStatsStore.setState({ kind: "network", area: { kind: "network" }, recent });
  } else {
    useStatsStore.setState({ recent });
  }
});
