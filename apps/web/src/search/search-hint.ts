import { create } from "zustand";

/** An errand an entry sends the visitor to the search field on: Departures asks for a station and opens its board. */
export type SearchErrand = "departures";

interface SearchHintState {
  readonly errand: SearchErrand | null;
  /** What the search field asks for while an errand runs; null asks for anything. */
  readonly placeholder: string | null;
  startErrand(errand: SearchErrand, placeholder: string): void;
  endErrand(): void;
}

/**
 * The search field's own words and order for one errand: the Departures entry asks for a station in the field's
 * placeholder, lists stations first and opens the chosen station's departures, so nothing is inserted under the
 * entries and nothing below them moves.
 */
export const useSearchHint = create<SearchHintState>((set) => ({
  errand: null,
  placeholder: null,
  startErrand: (errand, placeholder) => set({ errand, placeholder }),
  endErrand: () => set({ errand: null, placeholder: null }),
}));
