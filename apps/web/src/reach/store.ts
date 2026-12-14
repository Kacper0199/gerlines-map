import type { ReachResponse } from "@gerlines/schema/reach";
import { create } from "zustand";
import type { StationSelection } from "../state/place-store.ts";

export interface ReachOrigin {
  readonly station: StationSelection;
  readonly minutes: number;
}

export interface ReachState {
  /** The station whose reach the panel shows; the layer is on the map only while its card is. */
  readonly stationId: string | null;
  readonly answer: ReachResponse | null;
  /** The edge of the shown reach; it grows from 0 when the first answer is there. */
  readonly minutes: number;
  /** The reach the open planner was entered from: Back leads to it. */
  readonly origin: ReachOrigin | null;
  /** Opens the reach; with `minutes` (a link, or the way back from the planner) its edge stands there at once. */
  open(stationId: string, minutes?: number): void;
  close(): void;
  setAnswer(answer: ReachResponse | null): void;
  setMinutes(minutes: number): void;
  setOrigin(origin: ReachOrigin | null): void;
}

export const useReachStore = create<ReachState>()((set) => ({
  stationId: null,
  answer: null,
  minutes: 0,
  origin: null,
  open: (stationId, minutes = 0) => set({ stationId, answer: null, minutes }),
  close: () => set({ stationId: null, answer: null }),
  setAnswer: (answer) => set({ answer }),
  setMinutes: (minutes) => set({ minutes }),
  setOrigin: (origin) => set({ origin }),
}));
