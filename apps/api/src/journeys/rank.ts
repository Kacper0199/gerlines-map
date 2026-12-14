import { isBrokenJourney } from "@gerlines/schema/connection";
import {
  JOURNEY_SORTS,
  type JourneyLeg,
  type JourneyReliability,
  type JourneySort,
  type JourneySortOption,
} from "@gerlines/schema/journeys";

export interface Rankable {
  readonly id: string;
  readonly departure: string;
  readonly arrival: string;
  readonly durationS: number;
  readonly transfers: number;
  readonly reliability?: JourneyReliability | undefined;
  readonly legs?: readonly JourneyLeg[] | undefined;
}

type Compare = (a: Rankable, b: Rankable) => number;

const byDuration: Compare = (a, b) => a.durationS - b.durationS;
const byTransfers: Compare = (a, b) => a.transfers - b.transfers;
const byArrival: Compare = (a, b) => Date.parse(a.arrival) - Date.parse(b.arrival);
const byLateDeparture: Compare = (a, b) => Date.parse(b.departure) - Date.parse(a.departure);
const byDeparture: Compare = (a, b) => Date.parse(a.departure) - Date.parse(b.departure);
const byId: Compare = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function chain(...compares: Compare[]): Compare {
  return (a, b) => {
    for (const compare of compares) {
      const order = compare(a, b);
      if (order !== 0) {
        return order;
      }
    }
    return 0;
  };
}

/** Each order breaks its ties by the other criteria, then by departure and id, so it is total. */
export const RANKINGS: Readonly<Record<JourneySort, Compare>> = {
  fastest: chain(byDuration, byTransfers, byArrival, byDeparture, byId),
  fewestChanges: chain(byTransfers, byDuration, byArrival, byDeparture, byId),
  earliestArrival: chain(byArrival, byLateDeparture, byTransfers, byId),
  latestDeparture: chain(byLateDeparture, byArrival, byTransfers, byId),
};

export function defaultSort(arriveBy: boolean): JourneySort {
  return arriveBy ? "latestDeparture" : "earliestArrival";
}

/**
 * Fully rated journeys first, then partly rated ones (a train without a record could be the weak
 * one), then those without a rating; within a group the higher share of the least punctual rated
 * train first, then fewer unrated trains.
 */
function reliabilityGroup(journey: Rankable): number {
  if (journey.reliability?.status !== "known") return 2;
  return journey.reliability.unrated === 0 ? 0 : 1;
}

const byReliability: Compare = (a, b) => {
  const group = reliabilityGroup(a) - reliabilityGroup(b);
  if (group !== 0 || a.reliability?.status !== "known" || b.reliability?.status !== "known") {
    return group;
  }
  return (
    b.reliability.punctual6 - a.reliability.punctual6 ||
    a.reliability.unrated - b.reliability.unrated
  );
};

function ranking(sort: JourneySortOption, fallback: JourneySort): Compare {
  return sort === "mostReliable" ? chain(byReliability, RANKINGS[fallback]) : RANKINGS[sort];
}

/**
 * The journeys in the chosen order, each tagged with the criteria on which it ranks first. The
 * reliable order breaks its ties by `fallback`, the query's default order, and tags no journey. A journey with a
 * cancelled train or a missed change earns no tag: nobody reaches its arrival as listed.
 */
export function rankJourneys<T extends Rankable>(
  journeys: readonly T[],
  sort: JourneySortOption,
  fallback: JourneySort = "earliestArrival",
): (T & { readonly tags: JourneySort[] })[] {
  const tags = new Map<string, JourneySort[]>();
  const possible = journeys.filter(({ legs }) => !isBrokenJourney(legs ?? []));
  for (const criterion of JOURNEY_SORTS) {
    const best = [...possible].sort(RANKINGS[criterion])[0];
    if (best) {
      tags.set(best.id, [...(tags.get(best.id) ?? []), criterion]);
    }
  }
  return [...journeys]
    .sort(ranking(sort, fallback))
    .map((journey) => ({ ...journey, tags: tags.get(journey.id) ?? [] }));
}
