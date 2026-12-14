import type { Capabilities } from "@gerlines/assistant-contract";

export type Suggestion = Capabilities["suggestions"][number];
export type MapSelection = "train" | "station" | null;

const PICKS_MAX = 4;

/** The questions that can be asked now: those about the selected train or station first, the rest in their order. */
export function askable(
  suggestions: readonly Suggestion[],
  selection: MapSelection,
  recordedOnly: boolean,
): Suggestion[] {
  const open = suggestions.filter(
    (item) => (item.needs === null || item.needs === selection) && (item.recorded || !recordedOnly),
  );
  return [
    ...open.filter((item) => item.needs !== null),
    ...open.filter((item) => item.needs === null),
  ];
}

export function picks(questions: readonly Suggestion[]): Suggestion[] {
  return questions.slice(0, PICKS_MAX);
}
