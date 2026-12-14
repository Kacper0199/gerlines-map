import type { LineSort } from "@gerlines/schema/lines";
import type { StationSort } from "@gerlines/schema/pickers";
import { create } from "zustand";
import { usePanelStore } from "../state/panel-store.ts";
import type { BandMetric } from "./bands.ts";

export type LineDirectionId = 0 | 1;

/** What the pointer or the keyboard points at, in the panel or on the map; both sides light the same thing. */
export interface LineHover {
  /** Index of a section of the shown direction. */
  readonly section: number | null;
  /** Trip instance of a run. */
  readonly run: string | null;
}

export const NO_HOVER: LineHover = { section: null, run: null };

/** What the explorer is filtered by; kept while a line is open, so Back finds the list as it was left. */
export interface ExplorerFilter {
  readonly q: string;
  readonly category: string | null;
  readonly land: string | null;
  readonly sort: LineSort;
}

export const NO_FILTER: ExplorerFilter = { q: "", category: null, land: null, sort: "relevance" };

export interface LinesState {
  /** The line whose view is open; it stays while a train or station card covers the view. */
  readonly lineId: string | null;
  /** The view was opened from the explorer, so Back leads there. */
  readonly fromExplorer: boolean;
  readonly direction: LineDirectionId;
  readonly metric: BandMetric;
  /** The camera looks from the other side of the line. */
  readonly flipped: boolean;
  readonly hover: LineHover;
  /** Counts the requests to frame the whole line again. */
  readonly frames: number;
  readonly filter: ExplorerFilter;
  /** The order of the station picker, kept here so its drawer can say it while folded. */
  readonly stationSort: StationSort;
  setFilter(filter: Partial<ExplorerFilter>): void;
  setStationSort(sort: StationSort): void;
  setDirection(direction: LineDirectionId): void;
  setMetric(metric: BandMetric): void;
  flip(): void;
  frame(): void;
  setHover(hover: LineHover): void;
}

export const useLinesStore = create<LinesState>()((set, get) => ({
  lineId: null,
  fromExplorer: false,
  direction: 0,
  metric: "shares",
  flipped: false,
  hover: NO_HOVER,
  frames: 0,
  filter: NO_FILTER,
  stationSort: "size",
  setFilter: (filter) => set({ filter: { ...get().filter, ...filter } }),
  setStationSort: (stationSort) => set({ stationSort }),
  setDirection: (direction) => set({ direction, hover: NO_HOVER }),
  setMetric: (metric) => set({ metric }),
  flip: () => set({ flipped: !get().flipped }),
  frame: () => set({ frames: get().frames + 1 }),
  setHover: (hover) => {
    const now = get().hover;
    if (now.section !== hover.section || now.run !== hover.run) set({ hover });
  },
}));

/** Opens the lines explorer in the side panel. */
export function openExplorer(): void {
  useLinesStore.setState({ lineId: null, fromExplorer: false, hover: NO_HOVER });
  usePanelStore.getState().open("lines");
}

/** Opens the view of one line; the direction, the look from the other side and the hover start afresh. */
export function openLine(lineId: string, fromExplorer = false): void {
  const state = useLinesStore.getState();
  useLinesStore.setState({
    lineId,
    fromExplorer,
    hover: NO_HOVER,
    ...(state.lineId === lineId ? {} : { direction: 0 as const, flipped: false }),
  });
  usePanelStore.getState().open("line");
}

/** Back from a line: to the explorer it was opened from, else the panel closes. */
export function closeLine(): void {
  const { fromExplorer } = useLinesStore.getState();
  useLinesStore.setState({ lineId: null, fromExplorer: false, hover: NO_HOVER });
  if (fromExplorer) usePanelStore.getState().open("lines");
  else usePanelStore.getState().close("line");
}

/** Close: the explorer and the line view both go, whatever opened them. */
export function closeLines(): void {
  useLinesStore.setState({ lineId: null, fromExplorer: false, hover: NO_HOVER });
  const panels = usePanelStore.getState();
  panels.close("line");
  panels.close("lines");
}

export function resetLinesStore(): void {
  useLinesStore.setState({
    lineId: null,
    fromExplorer: false,
    direction: 0,
    metric: "shares",
    flipped: false,
    hover: NO_HOVER,
    frames: 0,
    filter: NO_FILTER,
    stationSort: "size",
  });
}
