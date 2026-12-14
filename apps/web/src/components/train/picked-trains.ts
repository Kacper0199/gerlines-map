import type { RunningTrain } from "@gerlines/schema/pickers";

export interface PickedTrain {
  readonly entry: RunningTrain;
  /** The instant the list was read for, in milliseconds. */
  readonly atMs: number;
}

const KEPT = 50;
const picks = new Map<string, PickedTrain>();

/**
 * Remembers a train picked from the list of running trains with what the list said of it: in a playback the detail of
 * today does not hold a past trip, so its card shows the list's own row instead and the two never disagree.
 */
export function notePickedTrain(entry: RunningTrain, atMs: number): void {
  const id = entry.train.tripInstanceId;
  picks.delete(id);
  picks.set(id, { entry, atMs });
  while (picks.size > KEPT) {
    const oldest = picks.keys().next().value;
    if (oldest === undefined) break;
    picks.delete(oldest);
  }
}

export function pickedTrainOf(id: string | null): PickedTrain | null {
  return id === null ? null : (picks.get(id) ?? null);
}
