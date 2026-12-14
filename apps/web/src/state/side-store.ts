import { create } from "zustand";
import { DEFAULT_SIDE, type Side } from "../theme/side-switch.ts";

export interface SideState {
  /** The side of the panel the pill switch shows: the map tools or the assistant. */
  readonly side: Side;
  setSide(side: Side): void;
}

export const useSideStore = create<SideState>()((set) => ({
  side: DEFAULT_SIDE,
  setSide: (side) => set({ side }),
}));
