import type { BoardDirection } from "@gerlines/schema/station-board";
import { create } from "zustand";
import { type BoardFilter, type BoardGroup, NO_FILTER } from "./model.ts";

/** The three faces of the station panel: its two boards and what is known about the place. */
export type StationView = BoardDirection | "station";

/** The API answers a window of at most 12 hours, and at most 12 hours back. */
export const SPAN_HOURS_MAX = 12;

export interface BoardSpan {
  /** Whole hours shown before the present and after it. */
  readonly back: number;
  readonly ahead: number;
}

const FIRST_SPAN: BoardSpan = { back: 0, ahead: 1 };

export interface BoardState {
  /** The station the fields below belong to; another station starts afresh. */
  readonly stationId: string | null;
  readonly view: StationView;
  readonly filter: BoardFilter;
  readonly span: BoardSpan;
  readonly scrollTop: number;
  /** The row a train was opened from, which takes the focus when the board comes back. */
  readonly openedKey: string | null;
  readonly hall: boolean;
  enter(stationId: string): void;
  setView(view: StationView): void;
  toggleGroup(group: BoardGroup): void;
  setTrack(track: string | null): void;
  clearFilter(): void;
  showEarlier(): void;
  showLater(): void;
  resetSpan(): void;
  remember(place: { readonly scrollTop?: number; readonly openedKey?: string | null }): void;
  setHall(hall: boolean): void;
}

const FRESH = {
  view: "departures",
  filter: NO_FILTER,
  span: FIRST_SPAN,
  scrollTop: 0,
  openedKey: null,
} as const;

const hours = ({ back, ahead }: BoardSpan) => back + ahead;

export const useBoardStore = create<BoardState>()((set, get) => ({
  stationId: null,
  ...FRESH,
  hall: false,
  enter: (stationId) => {
    if (get().stationId !== stationId) set({ stationId, ...FRESH });
  },
  setView: (view) => {
    if (get().view !== view) set({ view, scrollTop: 0, openedKey: null });
  },
  toggleGroup: (group) =>
    set(({ filter }) => ({
      filter: {
        ...filter,
        groups: filter.groups.includes(group)
          ? filter.groups.filter((one) => one !== group)
          : [...filter.groups, group],
      },
    })),
  setTrack: (track) => set(({ filter }) => ({ filter: { ...filter, track } })),
  clearFilter: () => set({ filter: NO_FILTER }),
  showEarlier: () =>
    set(({ span }) =>
      hours(span) < SPAN_HOURS_MAX ? { span: { ...span, back: span.back + 1 } } : {},
    ),
  showLater: () =>
    set(({ span }) =>
      hours(span) < SPAN_HOURS_MAX ? { span: { ...span, ahead: span.ahead + 1 } } : {},
    ),
  resetSpan: () => set({ span: FIRST_SPAN, scrollTop: 0, openedKey: null }),
  remember: (place) => set(place),
  setHall: (hall) => set({ hall }),
}));

export function spanIsFull(span: BoardSpan): boolean {
  return hours(span) >= SPAN_HOURS_MAX;
}
