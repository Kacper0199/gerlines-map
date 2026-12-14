import type { ProviderLimit, SourceDefinition, SourceMetadata } from "../sources.ts";
import {
  heatIndexProblem,
  lhpCollectionProblem,
  ninaMapDataProblem,
  pegelonlineProblem,
  zipProblem,
} from "./contract.ts";
import { DIFF_FOLDER_URL, diffListingProblem, diffPlanner } from "./dwd-diff.ts";
import { ninaDetailPlanner } from "./nina-details.ts";
import {
  CDC_NOW_URL,
  MAX_OBSERVATION_SITES,
  OBSERVATION_PRODUCTS,
  OBSERVATION_REQUESTS_PER_DAY,
  type ObservationGroup,
  observationPlanner,
} from "./observations.ts";
import { SharedBudget, type SweepSpec } from "./sweep.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MIB = 1024 * 1024;

export const HAZARD_SOURCE_IDS = [
  "dwd-cap-warnings-de",
  "dwd-cap-warnings-en",
  "nina-mowas-map",
  "nina-police-map",
  "lhp-flood-gauges",
  "lhp-flood-alerts",
  "pegelonline-water-levels",
  "dwd-heat-index",
  "nina-mowas-details",
  "nina-police-details",
  "dwd-cap-diff-listing",
  "dwd-cap-diff",
  "dwd-obs-precipitation-now",
  "dwd-obs-gust-now",
  "dwd-obs-wind-now",
  "dwd-obs-temperature-now",
] as const;

export type HazardSourceId = (typeof HAZARD_SOURCE_IDS)[number];

const DWD = "opendata.dwd.de";
const NINA = "warnung.bund.de";
/** The same host as `NINA`, a bucket of its own for the detail sweeps, so they never take a map's token. */
export const NINA_DETAILS = "warnung.bund.de/details";
const LHP = "api.hochwasserzentralen.de";
const PEGELONLINE = "pegelonline.wsv.de";
/** The same host as `DWD`, a bucket of its own for the sweeps of many small files (DIFF and 10-minute files). */
export const DWD_SWEEPS = "opendata.dwd.de/sweep";

/**
 * The gate lane of every hazard source: one hazard request at a time, whatever its host, so the hazard
 * feeds and sweeps together hold at most one of the recorder's in-flight slots and a slow or hanging DWD or
 * NINA cannot delay the train feeds (`recorder/hazard-lane.test.ts`).
 */
export const HAZARD_LANE = "hazards";

/**
 * Each provider's bucket; the polled feeds use about a tenth of theirs (WP-12.1a). The DWD sweep bucket lets
 * one request a second through: a 10-minute sweep of the 2,099 sites takes about 35 minutes.
 */
export const HAZARD_PROVIDER_LIMITS: Readonly<Record<string, ProviderLimit>> = {
  [DWD]: { capacity: 2, refillEveryMs: 20 * SECOND },
  [DWD_SWEEPS]: { capacity: 1, refillEveryMs: SECOND },
  [NINA]: { capacity: 2, refillEveryMs: 20 * SECOND },
  [NINA_DETAILS]: { capacity: 1, refillEveryMs: 20 * SECOND },
  [LHP]: { capacity: 2, refillEveryMs: 20 * SECOND },
  [PEGELONLINE]: { capacity: 1, refillEveryMs: MINUTE },
};

/**
 * The deadline of a polled hazard request (it holds the hazard lane while in flight): the slowest of 450
 * recorded answers of the eight WP-12.1a feeds took 3.2 s (2026-11-12 and 13), the largest body is 623 KB
 * (PEGELONLINE, gzip 58 KB), so 45 s is ample, and a hanging host gives the lane back after 45 s.
 */
const POLLED_TIMEOUT_MS = 45 * SECOND;

const CC_BY = { licence: "CC-BY-4.0", licenceUrl: "https://creativecommons.org/licenses/by/4.0/" };

const DWD_METADATA = {
  ...CC_BY,
  homepageUrl: "https://www.dwd.de/EN/ourservices/opendata/opendata.html",
  attribution: "Source: Deutscher Wetterdienst",
};

const NINA_METADATA = {
  homepageUrl: "https://warnung.bund.de/",
  licence: "LicenseRef-amtliche-Warnmeldung-UrhG-5-2",
  licenceUrl:
    "https://www.bbk.bund.de/DE/Warnung-Vorsorge/Warn-App-NINA/NINA-Rechtliches/nina-rechtliches_node.html",
  attribution:
    "Quelle: Warn-App NINA, Bundesamt für Bevölkerungsschutz und Katastrophenhilfe (BBK)",
};

const LHP_METADATA = {
  ...CC_BY,
  homepageUrl: "https://www.hochwasserzentralen.de/",
  attribution: "Datenquelle: www.hochwasserzentralen.de",
};

const CAP_FOLDER = `https://${DWD}/weather/alerts/cap/COMMUNEUNION_DWD_STAT`;

interface HazardSpec {
  readonly id: HazardSourceId;
  readonly url: string;
  readonly provider: string;
  readonly periodMs: number;
  readonly offsetMs: number;
  readonly jitterMs: number;
  readonly maxMiB: number;
  readonly contentType: string;
  readonly payloadCheck: (body: Buffer) => string | null;
  readonly staleAfterMs?: number;
  readonly metadata: SourceMetadata;
}

function hazardFeed(spec: HazardSpec): SourceDefinition {
  return {
    id: spec.id,
    kind: "http-document",
    url: spec.url,
    provider: spec.provider,
    periodMs: spec.periodMs,
    offsetMs: spec.offsetMs,
    jitterMs: spec.jitterMs,
    segmentPeriod: "day",
    maxBytes: spec.maxMiB * MIB,
    headersTimeoutMs: 20 * SECOND,
    totalTimeoutMs: POLLED_TIMEOUT_MS,
    contentType: spec.contentType,
    headers: {},
    secrets: [],
    redirectHosts: [],
    skipReason: null,
    metadata: spec.metadata,
    payloadCheck: spec.payloadCheck,
    lane: HAZARD_LANE,
    ...(spec.staleAfterMs ? { staleAfterMs: spec.staleAfterMs } : {}),
  };
}

function capWarnings(language: "DE" | "EN", offsetMs: number): SourceDefinition {
  const name = language === "DE" ? "German" : "English";
  return hazardFeed({
    id: `dwd-cap-warnings-${language === "DE" ? "de" : "en"}`,
    url: `${CAP_FOLDER}/Z_CAP_C_EDZW_LATEST_PVW_STATUS_PREMIUMDWD_COMMUNEUNION_${language}.zip`,
    provider: DWD,
    periodMs: 5 * MINUTE,
    offsetMs,
    jitterMs: 5 * SECOND,
    maxMiB: 32,
    contentType: "application/zip",
    payloadCheck: (body) => zipProblem(body, ".xml"),
    staleAfterMs: HOUR,
    metadata: {
      ...DWD_METADATA,
      name: `DWD CAP warnings for Gemeinde cells (${name}), LATEST snapshot`,
    },
  });
}

function ninaMap(id: HazardSourceId, path: string, label: string, offsetMs: number) {
  return hazardFeed({
    id,
    url: `https://${NINA}/api31/${path}/mapData.json`,
    provider: NINA,
    periodMs: 5 * MINUTE,
    offsetMs,
    jitterMs: 5 * SECOND,
    maxMiB: 8,
    contentType: "application/json",
    payloadCheck: ninaMapDataProblem,
    metadata: { ...NINA_METADATA, name: `NINA ${label} warnings, map data` },
  });
}

function lhpCollection(id: HazardSourceId, path: string, label: string, offsetMs: number) {
  return hazardFeed({
    id,
    url: `https://${LHP}/public/v1/data/${path}?format=geojson`,
    provider: LHP,
    periodMs: 10 * MINUTE,
    offsetMs,
    jitterMs: 5 * SECOND,
    maxMiB: 16,
    contentType: "application/geo+json",
    payloadCheck: lhpCollectionProblem,
    ...(path === "stations" ? { staleAfterMs: HOUR } : {}),
    metadata: { ...LHP_METADATA, name: `LHP ${label} (Länderübergreifendes Hochwasserportal)` },
  });
}

interface SweepSourceSpec {
  readonly id: HazardSourceId;
  readonly url: string;
  readonly provider: string;
  readonly periodMs: number;
  readonly offsetMs: number;
  readonly jitterMs: number;
  readonly maxMiB: number;
  readonly contentType: string;
  readonly totalTimeoutMs: number;
  readonly staleAfterMs?: number;
  readonly metadata: SourceMetadata;
  readonly sweep: SweepSpec;
}

function sweepSource(spec: SweepSourceSpec): SourceDefinition {
  return {
    id: spec.id,
    kind: "http-document",
    url: spec.url,
    provider: spec.provider,
    periodMs: spec.periodMs,
    offsetMs: spec.offsetMs,
    jitterMs: spec.jitterMs,
    segmentPeriod: "day",
    maxBytes: spec.maxMiB * MIB,
    headersTimeoutMs: 20 * SECOND,
    totalTimeoutMs: spec.totalTimeoutMs,
    contentType: spec.contentType,
    headers: {},
    secrets: [],
    redirectHosts: [],
    skipReason: null,
    metadata: spec.metadata,
    sweep: spec.sweep,
    lane: HAZARD_LANE,
    ...(spec.staleAfterMs ? { staleAfterMs: spec.staleAfterMs } : {}),
  };
}

/**
 * The detail document and GeoJSON area of every warning id and version in the map data its parent
 * recorded in the last 7 days, each once with at most three tries. At most 20 requests a
 * sweep and 400 a day (two a warning; MoWaS showed 8 items in 4 hours on 2026-11-12).
 */
function ninaDetails(
  id: HazardSourceId,
  parent: HazardSourceId,
  label: string,
  offsetMs: number,
): SourceDefinition {
  return sweepSource({
    id,
    url: `https://${NINA}/api31/warnings/`,
    provider: NINA_DETAILS,
    periodMs: 5 * MINUTE,
    offsetMs,
    jitterMs: 5 * SECOND,
    maxMiB: 16,
    contentType: "application/json",
    totalTimeoutMs: 30 * SECOND,
    metadata: { ...NINA_METADATA, name: `NINA ${label} warnings, detail documents and areas` },
    sweep: {
      mode: "follow",
      plan: ninaDetailPlanner(parent, 7 * DAY),
      accept: "application/json",
      maxPerSweep: 20,
      maxPerDay: 400,
      maxBytesPerDay: 128 * MIB,
      maxAttempts: 3,
      failStreak: 3,
      maxSweepMs: 4 * MINUTE,
      lookbackDays: 40,
      owedStaleMs: 30 * MINUTE,
    },
  });
}

/**
 * Every German and English DIFF file of the CAP feed for municipality cells, once each, from the newest
 * listing (the folder keeps 48 hours; a new file about every 10 minutes, 245 of 337 empty; the listing is read
 * every 30 minutes). At most 120 files a sweep, 1,000 a day (about three times a normal day) and
 * 256 MiB a day, each file at most 16 MiB.
 */
function capDiff(): SourceDefinition {
  return sweepSource({
    id: "dwd-cap-diff",
    url: DIFF_FOLDER_URL,
    provider: DWD_SWEEPS,
    periodMs: 10 * MINUTE,
    offsetMs: 5 * MINUTE + 20 * SECOND,
    jitterMs: 5 * SECOND,
    maxMiB: 16,
    contentType: "application/zip",
    totalTimeoutMs: 30 * SECOND,
    metadata: {
      ...DWD_METADATA,
      name: "DWD CAP warnings for Gemeinde cells, DIFF files with updates and cancels (German and English)",
    },
    sweep: {
      mode: "follow",
      plan: diffPlanner("dwd-cap-diff-listing", DAY),
      accept: "application/zip",
      maxPerSweep: 120,
      maxPerDay: 1_000,
      maxBytesPerDay: 256 * MIB,
      maxAttempts: 3,
      failStreak: 3,
      maxSweepMs: 8 * MINUTE,
      lookbackDays: 3,
      owedStaleMs: 70 * MINUTE,
    },
  });
}

const OBSERVATION_IDS: readonly HazardSourceId[] = [
  "dwd-obs-precipitation-now",
  "dwd-obs-gust-now",
  "dwd-obs-wind-now",
  "dwd-obs-temperature-now",
];

const OBSERVATION_LABELS: Readonly<Record<ObservationGroup, string>> = {
  temperature: "air temperature",
  precipitation: "precipitation",
  wind: "mean wind",
  gust: "wind gusts (extreme wind)",
};

/**
 * One parameter group's 10-minute `now` files for the sites of the site list, every 6 hours, each file once
 * a slot (conditional on its last valid answer), what a slot still owes asked again 30 and 60 minutes after
 * its sweep. A file holds the UTC day so far, rewritten every 30 minutes; the slots follow the first write
 * after midnight, when the file was seen to still hold the whole day before. The four groups share one daily
 * count (`budget`), whatever the site list says.
 */
function observations(
  group: ObservationGroup,
  offsetMs: number,
  seedDir: string | null,
  budget: SharedBudget,
) {
  return sweepSource({
    id: `dwd-obs-${group}-now`,
    url: `${CDC_NOW_URL}/${OBSERVATION_PRODUCTS[group].folder}/now/`,
    provider: DWD_SWEEPS,
    periodMs: 6 * HOUR,
    offsetMs,
    jitterMs: 30 * SECOND,
    maxMiB: 1,
    contentType: "application/zip",
    totalTimeoutMs: 30 * SECOND,
    staleAfterMs: 18 * HOUR,
    metadata: {
      ...DWD_METADATA,
      name: `DWD 10-minute observations of the current day (now), ${OBSERVATION_LABELS[group]}`,
      homepageUrl: "https://opendata.dwd.de/climate_environment/CDC/",
    },
    sweep: {
      mode: "periodic",
      plan: observationPlanner(group, seedDir),
      accept: "application/zip",
      maxPerSweep: MAX_OBSERVATION_SITES,
      maxPerDay: OBSERVATION_REQUESTS_PER_DAY,
      budget,
      maxBytesPerDay: 64 * MIB,
      maxAttempts: 1,
      failStreak: 5,
      maxSweepMs: 50 * MINUTE,
      retryOwedAfterMs: [30 * MINUTE, 30 * MINUTE],
      lookbackDays: 2,
      owedStaleMs: 2 * HOUR,
    },
  });
}

export interface HazardOptions {
  /** The recorder's seed folder, where the observation site list lives. */
  readonly seedDir?: string | null;
}

/**
 * The keyless official feeds whose history no server keeps for us (WP-12.1a, R-30, R-41): DWD warnings (about
 * 48 hours on the open data server, no archive), NINA MoWaS and police map data, LHP flood gauges and alerts,
 * PEGELONLINE water levels (31 days on the server) and the DWD thermal hazard index. Recorded byte for byte as
 * `http-document` sources with conditional GETs where the server supports them (all five answered 304 on
 * 2026-11-12), a body check per feed in place of the generic one, and day segments so a payload that only
 * differs from the one before in a few bytes costs a small patch frame. WP-12.1c adds what cannot be fetched
 * later: NINA detail documents, DWD's DIFF files (updates and cancels) with the folder listing they come
 * from, and DWD's 10-minute observations of the current day for the sites our stations use. On unless
 * `RECORDER_HAZARDS=0` (`configuredSources`).
 */
export function hazardSources(options: HazardOptions = {}): SourceDefinition[] {
  const seedDir = options.seedDir ?? null;
  const observationBudget = new SharedBudget(OBSERVATION_REQUESTS_PER_DAY, OBSERVATION_IDS);
  return [
    capWarnings("DE", MINUTE + 5 * SECOND),
    capWarnings("EN", MINUTE + 35 * SECOND),
    ninaMap("nina-mowas-map", "mowas", "MoWaS", 2 * MINUTE + 20 * SECOND),
    ninaMap("nina-police-map", "police", "police", 2 * MINUTE + 50 * SECOND),
    lhpCollection(
      "lhp-flood-gauges",
      "stations",
      "flood situation at the gauges",
      3 * MINUTE + 40 * SECOND,
    ),
    lhpCollection(
      "lhp-flood-alerts",
      "alerts",
      "regional flood warnings",
      4 * MINUTE + 10 * SECOND,
    ),
    hazardFeed({
      id: "pegelonline-water-levels",
      url: `https://${PEGELONLINE}/webservices/rest-api/v2/stations.json?timeseries=W&includeTimeseries=true&includeCurrentMeasurement=true`,
      provider: PEGELONLINE,
      periodMs: HOUR,
      offsetMs: 22 * MINUTE + 30 * SECOND,
      jitterMs: 30 * SECOND,
      maxMiB: 32,
      contentType: "application/json",
      payloadCheck: pegelonlineProblem,
      staleAfterMs: 3 * HOUR,
      metadata: {
        name: "PEGELONLINE current water levels of the federal waterways (WSV)",
        homepageUrl: "https://pegelonline.wsv.de/",
        licence: "DL-DE-ZERO-2.0",
        licenceUrl: "https://www.govdata.de/dl-de/zero-2-0",
        attribution: "Wasserstraßen- und Schifffahrtsverwaltung des Bundes (WSV), PEGELONLINE",
      },
    }),
    hazardFeed({
      id: "dwd-heat-index",
      url: `https://${DWD}/climate_environment/health/alerts/gt.json`,
      provider: DWD,
      periodMs: 6 * HOUR,
      offsetMs: HOUR + 5 * MINUTE,
      jitterMs: 2 * MINUTE,
      maxMiB: 4,
      contentType: "application/json",
      payloadCheck: heatIndexProblem,
      staleAfterMs: 30 * HOUR,
      metadata: {
        ...DWD_METADATA,
        name: "DWD thermal hazard index (Thermischer Gefahrenindex, gt.json)",
      },
    }),
    ninaDetails("nina-mowas-details", "nina-mowas-map", "MoWaS", 3 * MINUTE + 5 * SECOND),
    ninaDetails("nina-police-details", "nina-police-map", "police", 3 * MINUTE + 20 * SECOND),
    hazardFeed({
      id: "dwd-cap-diff-listing",
      url: DIFF_FOLDER_URL,
      provider: DWD,
      periodMs: 30 * MINUTE,
      offsetMs: 4 * MINUTE + 40 * SECOND,
      jitterMs: 5 * SECOND,
      maxMiB: 8,
      contentType: "text/html",
      payloadCheck: diffListingProblem,
      staleAfterMs: 90 * MINUTE,
      metadata: {
        ...DWD_METADATA,
        name: "DWD CAP DIFF folder listing for Gemeinde cells (which DIFF files exist)",
      },
    }),
    capDiff(),
    observations("precipitation", 11 * MINUTE, seedDir, observationBudget),
    observations("gust", 31 * MINUTE, seedDir, observationBudget),
    observations("wind", 36 * MINUTE, seedDir, observationBudget),
    observations("temperature", 41 * MINUTE, seedDir, observationBudget),
  ];
}
