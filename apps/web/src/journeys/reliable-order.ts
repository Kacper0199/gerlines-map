import type { Journey } from "@gerlines/schema/journeys";
import { journeyReliability, type ReliabilityEntry } from "./journey-view.ts";

export const JOURNEY_ORDERS = ["departure", "reliable"] as const;
export type JourneyOrder = (typeof JOURNEY_ORDERS)[number];

interface Rank {
  readonly group: number;
  readonly share: number;
  readonly gaps: number;
}

function rankOf(journey: Journey, entries: ReadonlyMap<string, ReliabilityEntry>): Rank | null {
  const hint = journeyReliability(journey, entries);
  if (hint.kind === "loading") return null;
  if (hint.kind !== "known") return { group: 2, share: 0, gaps: 0 };
  const gaps = hint.missing + hint.unrated;
  return { group: gaps === 0 ? 0 : 1, share: hint.share, gaps };
}

/**
 * The most reliable journeys first, by the rule of the API's `sort=mostReliable`: journeys whose every train is rated,
 * then partly rated ones, then those without a rating; within a group the better weakest train, then fewer trains
 * without a rating, then the earlier departure. The order waits until every rating is there, so rows move once. The
 * ratings are the ones the rows show, so ranking here asks the statistics for nothing more.
 */
export function orderJourneys(
  journeys: readonly Journey[],
  order: JourneyOrder,
  entries: ReadonlyMap<string, ReliabilityEntry>,
): readonly Journey[] {
  if (order === "departure") return journeys;
  const ranked = journeys.map((journey) => ({ journey, rank: rankOf(journey, entries) }));
  if (ranked.some(({ rank }) => rank === null)) return journeys;
  return ranked
    .sort(
      (a, b) =>
        (a.rank?.group ?? 0) - (b.rank?.group ?? 0) ||
        (b.rank?.share ?? 0) - (a.rank?.share ?? 0) ||
        (a.rank?.gaps ?? 0) - (b.rank?.gaps ?? 0),
    )
    .map(({ journey }) => journey);
}
