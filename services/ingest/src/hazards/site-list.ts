import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { DB } from "@gerlines/db";
import { type Kysely, sql } from "kysely";
import {
  OBSERVATION_GROUPS,
  type ObservationGroup,
  SITE_LIST_FORMAT,
  type SiteList,
  siteListProblem,
} from "./observations.ts";

export interface SiteRow {
  readonly parameter_group: string;
  readonly site_id: number;
}

/**
 * The sites that serve at least one stop place of a feed version at 10-minute resolution: the nearest site
 * within its distance limit and the height band site (`stop_place_weather_site`, migration 0099).
 */
export async function servingSites(db: Kysely<DB>, feedVersionId: number): Promise<SiteRow[]> {
  const result = await sql<SiteRow>`
    SELECT parameter_group, site_id FROM stop_place_weather_site
    WHERE feed_version_id = ${feedVersionId} AND resolution = '10_minutes' AND site_id IS NOT NULL
    UNION
    SELECT parameter_group, band_site_id FROM stop_place_weather_site
    WHERE feed_version_id = ${feedVersionId} AND resolution = '10_minutes' AND band_site_id IS NOT NULL
    ORDER BY 1, 2`.execute(db);
  return result.rows;
}

/** The site list file from those rows; refuses rows of an unknown group and a list the budget cannot hold. */
export function siteList(rows: readonly SiteRow[], producedAt: string, source: string): SiteList {
  const groups = Object.fromEntries(OBSERVATION_GROUPS.map((group) => [group, [] as string[]]));
  for (const row of rows) {
    const ids = groups[row.parameter_group];
    if (!ids) throw new Error(`unknown parameter group ${row.parameter_group}`);
    ids.push(String(row.site_id).padStart(5, "0"));
  }
  const list = {
    format: SITE_LIST_FORMAT,
    producedAt,
    source,
    groups: groups as Record<ObservationGroup, string[]>,
  };
  const problem = siteListProblem(list);
  if (problem) throw new Error(problem);
  return list;
}

/** Writes the list next to its final path and renames it, so the recorder never reads half a file. */
export async function writeSiteList(path: string, list: SiteList): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.part`;
  await writeFile(temporary, `${JSON.stringify(list, null, 2)}\n`);
  await rename(temporary, path);
}
