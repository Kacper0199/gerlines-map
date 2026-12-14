import { PRODUCT_CODES } from "@gerlines/schema/products";

/** The trips of one route that share a pattern, as the timetable counts them. */
export interface RoutePattern {
  readonly routeKey: string;
  readonly patternId: string;
  readonly rawName: string;
  readonly category: string;
  readonly foreign: boolean;
  readonly operatorId: string | null;
  readonly operatorName: string | null;
  readonly agencyKey: string | null;
  readonly product: string | null;
  readonly directionId: number | null;
  /** Trips on any day of the version, and those of the service day. */
  readonly allTrips: number;
  readonly tripsToday: number;
  readonly firstDepartureS: number | null;
  readonly lastDepartureS: number | null;
  readonly lastArrivalS: number | null;
  /** Stop places in running order, as indexes of the catalogue's places. */
  readonly stops: readonly number[];
}

const LONG_DISTANCE = new Set(["hsr", "ld", "night"]);
/** Names of letters alone that are lines people know, not products. */
const LETTER_LINES = new Set(["FEX", "HBX"]);
/** Special trains (DRF) and placeholders a feed files in the name field. */
const NO_LINES = new Set(["DRF", "LEER"]);
const DIGIT = /\d/u;
const LETTERS_THEN_NUMBER = /^(\p{L}+)\s*(\d.*)$/u;
const LONG_DISTANCE_PREFIX = /^(?:ICE|IC|EC)(\d+)$/u;

export const isLongDistance = (category: string): boolean => LONG_DISTANCE.has(category);

/**
 * The key one line's routes share by name: upper case without spaces; a long-distance line by its number alone, since
 * the timetable writes line 56 as `56` and, for its code-shared trips, as `IC56`. Null for a name that is no line: a
 * product (IC, RJ, Os), one or two letters, a special train.
 */
export function lineKeyOf(rawName: string | null, category: string): string | null {
  const name = (rawName ?? "").replace(/\s+/gu, "").toUpperCase();
  if (name === "" || NO_LINES.has(name)) return null;
  if (!DIGIT.test(name)) {
    const line = LETTER_LINES.has(name) || (name.length >= 3 && !PRODUCT_CODES.has(name));
    return line && !isLongDistance(category) ? name : null;
  }
  if (!isLongDistance(category)) return name;
  return `#${LONG_DISTANCE_PREFIX.exec(name)?.[1] ?? name}`;
}

/** How people write the line: `RE 1`, `S 3`, `ICE 11`; a bare number takes the product of its trips. */
export function displayNameOf(rawName: string, product: string | null): string {
  const name = rawName.trim();
  if (/^\d/u.test(name)) return product === null ? name : `${product} ${name}`;
  const parts = LETTERS_THEN_NUMBER.exec(name);
  return parts ? `${parts[1]} ${parts[2]}` : name;
}

const LETTERS: ReadonlyMap<string, string> = new Map([
  ["ä", "ae"],
  ["ö", "oe"],
  ["ü", "ue"],
  ["ß", "ss"],
  ["ł", "l"],
  ["ø", "o"],
  ["æ", "ae"],
]);

export function slugOf(text: string): string {
  const mapped = [...text.toLowerCase()].map((char) => LETTERS.get(char) ?? char).join("");
  return mapped
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
}

function union(parents: number[], a: number, b: number): void {
  const root = (at: number): number => {
    let found = at;
    while (parents[found] !== found) found = parents[found] as number;
    return found;
  };
  parents[root(b)] = root(a);
}

function overlap(a: ReadonlySet<number>, b: ReadonlySet<number>): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const stop of small) if (large.has(stop)) shared += 1;
  return shared;
}

/**
 * The lines among the patterns of one key: routes belong together when they share at least half the stops of the
 * smaller one (long distance: two stops, since one number names one corridor of the country), directly or through
 * another route, so the RE1 of the Rhine and the RE1 of the Havel stay apart although both are RE1.
 */
export function splitByStops(
  patterns: readonly RoutePattern[],
  longDistance: boolean,
): RoutePattern[][] {
  const routes = new Map<string, { patterns: RoutePattern[]; stops: Set<number> }>();
  for (const pattern of patterns) {
    const route = routes.get(pattern.routeKey) ?? { patterns: [], stops: new Set<number>() };
    route.patterns.push(pattern);
    for (const stop of pattern.stops) route.stops.add(stop);
    routes.set(pattern.routeKey, route);
  }
  const list = [...routes.values()];
  const parents = list.map((_, index) => index);
  list.forEach((a, i) => {
    list.slice(i + 1).forEach((b, offset) => {
      const half = Math.ceil(Math.min(a.stops.size, b.stops.size) / 2);
      const needed = longDistance ? 2 : Math.max(2, half);
      if (overlap(a.stops, b.stops) >= needed) union(parents, i, i + 1 + offset);
    });
  });
  const groups = new Map<number, RoutePattern[]>();
  list.forEach((route, index) => {
    let root = index;
    while (parents[root] !== root) root = parents[root] as number;
    groups.set(root, [...(groups.get(root) ?? []), ...route.patterns]);
  });
  return [...groups.values()];
}

/** The value most trips carry; the first by name among equals, so a rebuild picks the same. */
export function commonest<T>(
  items: readonly T[],
  keyOf: (item: T) => string | null,
  weightOf: (item: T) => number,
): string | null {
  const weights = new Map<string, number>();
  for (const item of items) {
    const value = keyOf(item);
    if (value !== null) weights.set(value, (weights.get(value) ?? 0) + weightOf(item));
  }
  let best: [string, number] | null = null;
  for (const entry of weights) {
    if (!best || entry[1] > best[1] || (entry[1] === best[1] && entry[0] < best[0])) best = entry;
  }
  return best?.[0] ?? null;
}

const weightOf = (pattern: RoutePattern) => pattern.tripsToday * 1000 + pattern.allTrips;

/** The run that stands for a set of patterns: many trips over many stops. */
export function mainPattern(patterns: readonly RoutePattern[]): RoutePattern {
  return patterns.reduce((best, pattern) => {
    const gain = weightOf(pattern) * pattern.stops.length - weightOf(best) * best.stops.length;
    return gain > 0 || (gain === 0 && pattern.patternId < best.patternId) ? pattern : best;
  });
}

/** Whether `pattern` runs the stops it shares with `reference` the same way round; null when they say nothing. */
export function sameWay(pattern: RoutePattern, reference: RoutePattern): boolean | null {
  const positions = new Map(reference.stops.map((stop, index) => [stop, index]));
  let sum = 0;
  let last: number | undefined;
  for (const stop of pattern.stops) {
    const position = positions.get(stop);
    if (position === undefined) continue;
    if (last !== undefined) sum += Math.sign(position - last);
    last = position;
  }
  return sum === 0 ? null : sum > 0;
}

export interface LineDirections {
  /** Index 0 and 1 are the line's directions; 1 is empty for a ring or a one-way line. */
  readonly patterns: readonly [readonly RoutePattern[], readonly RoutePattern[]];
}

/**
 * The patterns by direction, told by the order of the stops they share with the main run, else by the timetable's own
 * direction. Direction 0 is the one the timetable calls 0 on the main run, so it stays the same from version to version.
 */
export function directionsOf(patterns: readonly RoutePattern[]): LineDirections {
  const main = mainPattern(patterns);
  const along: RoutePattern[] = [];
  const against: RoutePattern[] = [];
  for (const pattern of patterns) {
    const same =
      sameWay(pattern, main) ??
      (pattern.directionId === null ||
        main.directionId === null ||
        pattern.directionId === main.directionId);
    (same ? along : against).push(pattern);
  }
  const swapped = main.directionId === 1 && against.length > 0;
  return { patterns: swapped ? [against, along] : [along, against] };
}
