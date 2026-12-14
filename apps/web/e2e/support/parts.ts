import type { Viewport } from "./viewports.ts";

/**
 * Seconds each spec file takes on each viewport on the CI runner (two cores, SwiftShader, one worker): the median, over
 * the shards of three runs of 2026-12-10 and 2026-12-11, of the time from one test's result line to the next, so skipped
 * tests and the setup of each file count too. Playwright's own `--shard` cuts the list by the count of tests, which put
 * the many quick panel tests of the phone and the tablet in one shard and the few long desktop flows in the other
 * (18 against 35 minutes); the parts are cut by these times instead.
 */
export const CI_SECONDS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  phone: {
    axe: 146,
    glass: 9,
    lines: 43,
    outlook: 13,
    overlap: 47,
    panels: 59,
    "phone-home": 6,
    select: 13,
    sheet: 73,
    shell: 30,
    station: 28,
    transitions: 17,
    visual: 48,
    resilience: 180,
    "flows-edge": 110,
  },
  "tablet-portrait": {
    axe: 264,
    glass: 40,
    lines: 48,
    outlook: 13,
    overlap: 1,
    panels: 104,
    select: 20,
    station: 38,
    transitions: 11,
    visual: 34,
  },
  "tablet-landscape": { select: 22 },
  desktop: {
    axe: 321,
    badges: 122,
    camera: 216,
    copy: 64,
    "deep-link": 32,
    glass: 34,
    journeys: 70,
    keyboard: 47,
    lines: 64,
    marks: 213,
    modes: 26,
    motion: 27,
    outlook: 12,
    overlap: 93,
    panels: 113,
    "phone-home": 5,
    profile: 40,
    rotate: 82,
    "route-join": 23,
    select: 28,
    shell: 46,
    station: 47,
    "style-switch": 489,
    terrain: 55,
    "terrain-relief": 369,
    transitions: 305,
    vehicle: 14,
    visual: 79,
    resilience: 180,
    "flows-edge": 110,
  },
  large: { select: 48 },
};

/**
 * A spec not yet timed on the runner counts as two minutes, about twice the mean of those timed, until its time from the
 * first CI run is added above.
 */
export const UNTIMED_SECONDS = 120;

export interface Part {
  readonly index: number;
  readonly total: number;
}

/** Reads `<index>/<total>` (`E2E_PART`), counted from 1; nothing means the whole suite. */
export function parsePart(value: string | undefined): Part | undefined {
  if (!value) return undefined;
  const match = /^(\d+)\/(\d+)$/.exec(value);
  const index = Number(match?.[1]);
  const total = Number(match?.[2]);
  if (!match || total < 1 || index < 1 || index > total) {
    throw new Error(`E2E_PART is ${value}: it takes <index>/<total>, as 2/3`);
  }
  return { index, total };
}

export function secondsOf(project: string, spec: string): number {
  return CI_SECONDS[project]?.[spec] ?? UNTIMED_SECONDS;
}

/**
 * Deals every spec of every viewport to one of `total` parts, the longest first, each to the part with the least
 * time so far (ties to the lower part), so each part takes about the same time. Returns the part (from 1) of each
 * `<project> <spec>`.
 */
export function dealParts(viewports: readonly Viewport[], total: number): Map<string, number> {
  const runs = viewports
    .flatMap((viewport) => viewport.specs.map((spec) => ({ project: viewport.name, spec })))
    .map((run) => ({
      key: `${run.project} ${run.spec}`,
      seconds: secondsOf(run.project, run.spec),
    }))
    .sort((a, b) => b.seconds - a.seconds || (a.key < b.key ? -1 : 1));
  const loads = Array.from({ length: total }, () => 0);
  const parts = new Map<string, number>();
  for (const run of runs) {
    const least = loads.indexOf(Math.min(...loads));
    loads[least] = (loads[least] as number) + run.seconds;
    parts.set(run.key, least + 1);
  }
  return parts;
}

/** The viewports with only the specs of `part`; a viewport left without specs is left out. */
export function viewportsInPart(viewports: readonly Viewport[], part: Part): Viewport[] {
  const parts = dealParts(viewports, part.total);
  return viewports
    .map((viewport) => ({
      ...viewport,
      specs: viewport.specs.filter((spec) => parts.get(`${viewport.name} ${spec}`) === part.index),
    }))
    .filter((viewport) => viewport.specs.length > 0);
}

/** The runner time of each part, in seconds. */
export function partSeconds(viewports: readonly Viewport[], total: number): number[] {
  const loads = Array.from({ length: total }, () => 0);
  for (const [key, part] of dealParts(viewports, total)) {
    const [project, spec] = key.split(" ") as [string, string];
    loads[part - 1] = (loads[part - 1] as number) + secondsOf(project, spec);
  }
  return loads;
}
