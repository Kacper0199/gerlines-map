import { create } from "zustand";

/** What a link named that the page could not find: a train, a line, or a station of a journey. */
export type LinkMiss = "train" | "line" | "journey";

interface LinkNoticeState {
  readonly miss: LinkMiss | null;
  show(miss: LinkMiss): void;
  dismiss(): void;
}

/** The short notice a link that names nothing leaves on the map, until it is closed or the visitor goes Back. */
export const useLinkNotice = create<LinkNoticeState>((set) => ({
  miss: null,
  show: (miss) => set({ miss }),
  dismiss: () => set({ miss: null }),
}));
