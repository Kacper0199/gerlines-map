import type { NamingLabels } from "./train-naming.ts";

const DIGITS_ONLY = /^\d+$/;

/** The title the API gives a train, with the word a bare number needs: Line 14, Train 9580 (DESIGN.md train card rules). */
export function apiTrainTitle(
  train: { readonly title: string; readonly line: string | null },
  labels: NamingLabels,
): string {
  if (!DIGITS_ONLY.test(train.title)) return train.title;
  return train.title === train.line ? labels.line(train.title) : labels.trainNumber(train.title);
}
