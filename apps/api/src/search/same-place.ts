import { foldText } from "./fold.ts";

/** Two stop places with one display name this close are one station, whatever rows the timetable gives them. */
export const SAME_PLACE_M = 250;

export interface NamedPoint {
  readonly name: string;
  readonly lon: number;
  readonly lat: number;
}

export function metresApart(
  a: Pick<NamedPoint, "lon" | "lat">,
  b: Pick<NamedPoint, "lon" | "lat">,
): number {
  const north = (a.lat - b.lat) * 111_200;
  const east = (a.lon - b.lon) * 111_200 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(north, east);
}

export function samePlace(a: NamedPoint, b: NamedPoint): boolean {
  return foldText(a.name) === foldText(b.name) && metresApart(a, b) <= SAME_PLACE_M;
}

/**
 * The items that name one place: one folded display name, each within 250 m of every other item of the group, so no
 * group spans more than 250 m and no chain of places joins two ends farther apart. An item joins the first group it
 * fits, in the items' order; an item alone is a group of one; groups keep the order of their first items.
 */
export function samePlaceGroups<T extends NamedPoint>(items: readonly T[]): T[][] {
  const byName = new Map<string, T[][]>();
  const groups: T[][] = [];
  for (const item of items) {
    const key = foldText(item.name);
    const named = byName.get(key) ?? [];
    const fits = named.find((group) =>
      group.every((held) => metresApart(held, item) <= SAME_PLACE_M),
    );
    if (fits) {
      fits.push(item);
    } else {
      const group = [item];
      named.push(group);
      groups.push(group);
    }
    byName.set(key, named);
  }
  return groups;
}

/** What decides which place of a group stands for the others. */
export interface SurvivorFacts {
  readonly id: string;
  /** Whether the place is a station of `station_tier`. */
  readonly tierStation: boolean;
  readonly trains: number;
  readonly inNewestFeed?: boolean;
}

/**
 * The order in which places of one group stand for the others, the same in search and the station picker: a station of
 * `station_tier` first, then the busiest, then one of the newest feed, then the smallest id.
 */
export function survivorFirst(a: SurvivorFacts, b: SurvivorFacts): number {
  return (
    Number(b.tierStation) - Number(a.tierStation) ||
    b.trains - a.trains ||
    Number(b.inNewestFeed ?? true) - Number(a.inNewestFeed ?? true) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}
