import {
  JOURNEY_RELIABILITY_MIN_RUNS,
  JOURNEY_RELIABILITY_OPERATOR_MAX,
  JOURNEY_RELIABILITY_TRAINS_MAX,
  type JourneyLeg,
  type JourneyReliability,
  type TrainReliability,
  type TransitLeg,
} from "@gerlines/schema/journeys";
import type { ReliabilityKey } from "./reliability.ts";

const TRAIN_NUMBER = /^[0-9A-Za-z]{1,12}$/;
const OPERATOR_NAME = /^[\p{L}\p{N}][\p{L}\p{N} .,&()'+-]*$/u;

/**
 * Punctuality of the asked trains it read, in any order: a train it did not read in time is left
 * out. Null when the statistics cannot be read at all.
 */
export type ReliabilityLookup = (
  keys: readonly ReliabilityKey[],
) => Promise<readonly TrainReliability[] | null>;

interface WithLegs {
  readonly legs: readonly JourneyLeg[];
}

export function keyText(key: ReliabilityKey): string {
  return `${key.category}~${key.number}~${key.operator ?? ""}`;
}

/** The train of a leg as the reliability route reads it, the way the planner builds its keys. */
export function legReliabilityKey(leg: TransitLeg): ReliabilityKey | null {
  if (!(leg.tripNumber && TRAIN_NUMBER.test(leg.tripNumber))) return null;
  const operator = leg.operator?.trim() ?? "";
  const named =
    operator !== "" &&
    operator.length <= JOURNEY_RELIABILITY_OPERATOR_MAX &&
    OPERATOR_NAME.test(operator);
  return { category: leg.category, number: leg.tripNumber, operator: named ? operator : null };
}

function transitLegs(journey: WithLegs): { leg: TransitLeg; index: number }[] {
  return journey.legs.flatMap((leg, index) => (leg.kind === "transit" ? [{ leg, index }] : []));
}

/** Each train of the journeys once, in journey order, at most as many as the reliability route reads. */
export function reliabilityKeys(journeys: readonly WithLegs[]): ReliabilityKey[] {
  const keys = new Map<string, ReliabilityKey>();
  for (const journey of journeys) {
    for (const { leg } of transitLegs(journey)) {
      const key = legReliabilityKey(leg);
      if (key && keys.size < JOURNEY_RELIABILITY_TRAINS_MAX) keys.set(keyText(key), key);
    }
  }
  return [...keys.values()];
}

/** Why a train has no entry: the statistics could not be read, or this answer did not read it. */
export type UnreadReason = "unavailable" | "not_read";

/**
 * A journey is as reliable as its least punctual train with at least
 * JOURNEY_RELIABILITY_MIN_RUNS recorded runs, the planner's rule; the trains without such a record
 * are counted. Without any rated train it is missing: for few runs, or with the first train's
 * reason (no number, no observations, ambiguous, or `unread` for a train without an entry).
 */
export function journeyReliability(
  journey: WithLegs,
  entries: ReadonlyMap<string, TrainReliability>,
  unread: UnreadReason = "not_read",
): JourneyReliability {
  const looked = transitLegs(journey).map(({ leg, index }) => {
    const key = legReliabilityKey(leg);
    const entry = key === null ? null : entries.get(keyText(key));
    return { index, key, entry };
  });
  const rated = looked.flatMap(({ index, entry }) =>
    entry?.status === "known" && entry.runs >= JOURNEY_RELIABILITY_MIN_RUNS
      ? [{ index, entry }]
      : [],
  );
  const weakest = rated.reduce<(typeof rated)[number] | null>(
    (low, next) => (low === null || next.entry.punctual6 < low.entry.punctual6 ? next : low),
    null,
  );
  if (weakest) {
    return {
      status: "known",
      punctual6: weakest.entry.punctual6,
      runs: weakest.entry.runs,
      legIndex: weakest.index,
      unrated: looked.length - rated.length,
    };
  }
  if (looked.some(({ entry }) => entry?.status === "known")) {
    return { status: "missing", reason: "few_runs" };
  }
  const first = looked[0];
  if (!first || first.key === null) return { status: "missing", reason: "no_number" };
  return {
    status: "missing",
    reason: first.entry?.status === "missing" ? first.entry.reason : unread,
  };
}

/**
 * The journeys with their reliability, from one lookup of their trains. A train past the
 * 30-train cap, or one the lookup left out, answers `not_read`; when there are no statistics or the
 * lookup fails as a whole, every train answers `unavailable`.
 */
export async function withReliability<T extends WithLegs>(
  journeys: readonly T[],
  lookup: ReliabilityLookup | undefined,
): Promise<(T & { reliability: JourneyReliability })[]> {
  const keys = reliabilityKeys(journeys);
  const found = keys.length === 0 || !lookup ? null : await lookup(keys);
  const unread: UnreadReason = found === null && keys.length > 0 ? "unavailable" : "not_read";
  const entries = new Map((found ?? []).map((entry) => [keyText(entry), entry] as const));
  return journeys.map((journey) => ({
    ...journey,
    reliability: journeyReliability(journey, entries, unread),
  }));
}
