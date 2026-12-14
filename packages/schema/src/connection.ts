import type { JourneyLeg, TransitLeg, WalkLeg } from "./journeys.ts";

/**
 * A change between two trains by the times known now. `planned`: no realtime of either train at this change, so only
 * the timetable speaks. `holds` and `short` (less time than the walk takes): a known time counts. `missed`: the second
 * train leaves before the first arrives. `cancelled`: one of the trains does not run here.
 */
export type ConnectionState = "planned" | "holds" | "short" | "missed" | "cancelled";

export interface Connection {
  readonly state: ConnectionState;
  /** From the arrival to the departure, expected times where known; negative when the train is gone. */
  readonly bufferS: number;
  /** Whether realtime of both trains is known at this change; else one side is the timetable's. */
  readonly bothKnown: boolean;
}

function stateOf(bufferS: number, walkS: number, known: boolean): ConnectionState {
  if (!known) return "planned";
  if (bufferS < 0) return "missed";
  return bufferS < walkS ? "short" : "holds";
}

export function connectionOf(
  arrive: TransitLeg,
  depart: TransitLeg,
  walk: Pick<WalkLeg, "durationS"> | null,
): Connection {
  const bufferS = Math.round((Date.parse(depart.departure) - Date.parse(arrive.arrival)) / 1000);
  const arrival = (arrive.live?.arrivalDelayS ?? null) !== null;
  const departure = (depart.live?.departureDelayS ?? null) !== null;
  const bothKnown = arrival && departure;
  if (arrive.cancelled || depart.cancelled) return { state: "cancelled", bufferS, bothKnown };
  if (depart.staySeated) return { state: "planned", bufferS, bothKnown };
  const state = stateOf(bufferS, walk?.durationS ?? 0, arrival || departure);
  return { state, bufferS, bothKnown };
}

/** Whether a journey cannot be made as listed: a train of it is cancelled or a change is missed. */
export function isBrokenJourney(legs: readonly JourneyLeg[]): boolean {
  let before: TransitLeg | null = null;
  let walk: WalkLeg | null = null;
  for (const leg of legs) {
    if (leg.kind === "walk") {
      walk = leg;
      continue;
    }
    if (leg.cancelled || (before && connectionOf(before, leg, walk).state === "missed")) {
      return true;
    }
    before = leg;
    walk = null;
  }
  return false;
}
