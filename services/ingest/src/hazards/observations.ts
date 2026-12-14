import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isRecord } from "../guards.ts";
import { errorMessage } from "../log.ts";
import { zipMemberNames, zipProblem } from "./contract.ts";
import type { SweepItem, SweepPlan, SweepPlanInput } from "./sweep.ts";

export const CDC_NOW_URL =
  "https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/10_minutes";

export const OBSERVATION_GROUPS = ["temperature", "precipitation", "wind", "gust"] as const;
export type ObservationGroup = (typeof OBSERVATION_GROUPS)[number];

interface Product {
  readonly folder: string;
  readonly file: string;
  readonly member: string;
}

/** The DWD 10-minute `now` product of each parameter group, as WP-12.2 maps groups to folders. */
export const OBSERVATION_PRODUCTS: Readonly<Record<ObservationGroup, Product>> = {
  temperature: { folder: "air_temperature", file: "TU", member: "tu" },
  precipitation: { folder: "precipitation", file: "nieder", member: "rr" },
  wind: { folder: "wind", file: "wind", member: "ff" },
  gust: { folder: "extreme_wind", file: "extrema_wind", member: "fx" },
};

/** Relative to `RECORDER_SEED_DIR` (the container's `/seed`, the host's `data/inputs`). */
export const SITE_LIST_PATH = "dwd-reference/observation-sites-10_minutes.json";
export const SITE_LIST_FORMAT = "gerlines-observation-sites/1";

/** Sweeps a day the cadence gives (every 6 hours) and the budget all four groups share. */
export const OBSERVATION_SWEEPS_PER_DAY = 4;
export const OBSERVATION_REQUESTS_PER_DAY = 10_000;
export const MAX_OBSERVATION_SITES = OBSERVATION_REQUESTS_PER_DAY / OBSERVATION_SWEEPS_PER_DAY;

const SITE_ID = /^\d{5}$/;

export interface SiteList {
  readonly producedAt: string;
  readonly source: string;
  readonly groups: Readonly<Record<ObservationGroup, readonly string[]>>;
}

export type SiteListRead = { readonly list: SiteList } | { readonly problem: string };

function groupProblem(group: ObservationGroup, ids: unknown): string | null {
  if (!Array.isArray(ids)) return `site list has no ${group} list`;
  const bad = ids.find((id) => typeof id !== "string" || !SITE_ID.test(id));
  if (bad !== undefined)
    return `site list ${group} holds ${JSON.stringify(bad)}, not a 5-digit DWD site id`;
  return new Set(ids).size === ids.length ? null : `site list ${group} repeats a site`;
}

/** Why a parsed site list cannot be used, or null: the format, every group, the ids and the budget. */
export function siteListProblem(value: unknown): string | null {
  if (!isRecord(value) || value.format !== SITE_LIST_FORMAT) {
    return `site list is not in the format ${SITE_LIST_FORMAT}`;
  }
  if (typeof value.producedAt !== "string" || typeof value.source !== "string") {
    return "site list does not say when and from what it was produced";
  }
  if (!isRecord(value.groups)) return "site list has no groups";
  for (const group of OBSERVATION_GROUPS) {
    const problem = groupProblem(group, value.groups[group]);
    if (problem) return problem;
  }
  const total = OBSERVATION_GROUPS.reduce(
    (sum, group) => sum + ((value.groups as Record<string, unknown[]>)[group]?.length ?? 0),
    0,
  );
  if (total === 0) return "site list names no site";
  return total > MAX_OBSERVATION_SITES
    ? `site list names ${total} sites, more than the ${MAX_OBSERVATION_SITES} that ${OBSERVATION_SWEEPS_PER_DAY} sweeps a day fit into ${OBSERVATION_REQUESTS_PER_DAY} requests`
    : null;
}

/**
 * The site list the reference areas step provides, read from the seed folder. Missing, unreadable or
 * invalid means the observation sources are not configured: they never fall back to every DWD site.
 */
export async function readSiteList(seedDir: string | null): Promise<SiteListRead> {
  if (!seedDir) return { problem: "not configured: RECORDER_SEED_DIR is not set" };
  const path = join(seedDir, SITE_LIST_PATH);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    const missing = error instanceof Error && "code" in error && error.code === "ENOENT";
    return {
      problem: missing
        ? `not configured: no site list at ${SITE_LIST_PATH} in the seed folder`
        : `not configured: site list unreadable: ${errorMessage(error)}`,
    };
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { problem: "not configured: site list is not JSON" };
  }
  const problem = siteListProblem(value);
  return problem ? { problem: `not configured: ${problem}` } : { list: value as SiteList };
}

export function totalSites(list: SiteList): number {
  return OBSERVATION_GROUPS.reduce((sum, group) => sum + list.groups[group].length, 0);
}

export function observationUrl(group: ObservationGroup, site: string): string {
  if (!SITE_ID.test(site)) throw new Error("not a DWD site id");
  const { folder, file } = OBSERVATION_PRODUCTS[group];
  return `${CDC_NOW_URL}/${folder}/now/10minutenwerte_${file}_${site}_now.zip`;
}

/** A 10-minute `now` zip with one member: the product file of this group and site. */
export function observationProblem(
  group: ObservationGroup,
  site: string,
): (body: Buffer) => string | null {
  const member = new RegExp(
    `^produkt_zehn_now_${OBSERVATION_PRODUCTS[group].member}_\\d{8}_\\d{8}_${site}\\.txt$`,
  );
  return (body) => {
    const problem = zipProblem(body, ".txt");
    if (problem) return problem;
    const names = zipMemberNames(body);
    if (names.length !== 1 || !member.test(names[0] ?? "")) {
      return `zip does not hold exactly the product file of site ${site}`;
    }
    return null;
  };
}

/**
 * The plan of one group's observation source: every site of the group in the list, each owed once per
 * slot. The four sources share one daily count of `OBSERVATION_REQUESTS_PER_DAY` (`SharedBudget`), so they
 * stay under it whatever the list holds, a list replaced during the day included.
 */
export function observationPlanner(
  group: ObservationGroup,
  seedDir: string | null,
): (input: SweepPlanInput) => Promise<SweepPlan> {
  return async () => {
    const read = await readSiteList(seedDir);
    if ("problem" in read) return { problem: read.problem, items: [], refused: 0 };
    const sites = [...read.list.groups[group]].sort();
    const items: SweepItem[] = sites.map((site) => ({
      url: observationUrl(group, site),
      since: null,
      check: observationProblem(group, site),
    }));
    return { problem: null, items, refused: 0 };
  };
}
