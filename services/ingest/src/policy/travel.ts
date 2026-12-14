import type { HazardSourceId } from "../hazards/sources.ts";

const MINUTE = 60_000;
const TRAVEL_PRIMARY = "delfi-mobilithek-rt";

/**
 * The official warning lists no server keeps a history of, kept in travel mode at a quarter of the hour: DWD
 * warnings in German (the English file carries the same warnings), NINA MoWaS and police, LHP flood alerts,
 * and the daily DWD thermal hazard index at its own cadence. At most about 21 MB a day (the DWD LATEST file,
 * 214 KB, changes about every 10 minutes; the others are a few KB and mostly 304s). LHP gauges, PEGELONLINE
 * (31 days on its server) and the English DWD file wait. NINA details follow their map data (a few KB a new
 * warning); the DWD DIFF listing (312 KB a fetch) and its files wait, and the folder keeps 48 hours for the
 * catch-up; the 10-minute observation sweeps wait.
 */
const TRAVEL_HAZARDS: Readonly<Record<HazardSourceId, number | null>> = {
  "dwd-cap-warnings-de": 15 * MINUTE,
  "dwd-cap-warnings-en": null,
  "nina-mowas-map": 15 * MINUTE,
  "nina-police-map": 15 * MINUTE,
  "lhp-flood-gauges": null,
  "lhp-flood-alerts": 15 * MINUTE,
  "pegelonline-water-levels": null,
  "dwd-heat-index": 6 * 60 * MINUTE,
  "nina-mowas-details": 15 * MINUTE,
  "nina-police-details": 15 * MINUTE,
  "dwd-cap-diff-listing": null,
  "dwd-cap-diff": null,
  "dwd-obs-precipitation-now": null,
  "dwd-obs-gust-now": null,
  "dwd-obs-wind-now": null,
  "dwd-obs-temperature-now": null,
};

/**
 * The light source set for metered networks: the official DELFI feed every 5 minutes (about 1.5 MB gzip a
 * fetch, so about 430 MB a day), the DELFI alerts every 15 minutes and the hazard warning lists above. Every
 * other source waits and its time becomes a recorded gap; DELFI minutes can be backfilled from the traines
 * mirror later.
 */
export const TRAVEL_PERIODS: Readonly<Record<string, number>> = {
  [TRAVEL_PRIMARY]: 5 * MINUTE,
  "delfi-gtfs-sa": 15 * MINUTE,
  ...Object.fromEntries(
    Object.entries(TRAVEL_HAZARDS).filter((entry): entry is [string, number] => entry[1] !== null),
  ),
};

/** Without Mobilithek access, the mirror's hourly de-incremented checkpoint stands in for the DELFI feed. */
export const TRAVEL_FALLBACK_PERIODS: Readonly<Record<string, number>> = {
  "delfi-gtfs-rt-deincr": 60 * MINUTE,
};

/** Source id to travel cadence, for the sources this recorder actually runs. */
export function travelPlan(runningIds: readonly string[]): ReadonlyMap<string, number> {
  const running = new Set(runningIds);
  const periods = running.has(TRAVEL_PRIMARY)
    ? TRAVEL_PERIODS
    : { ...TRAVEL_PERIODS, ...TRAVEL_FALLBACK_PERIODS };
  return new Map(Object.entries(periods).filter(([id]) => running.has(id)));
}
