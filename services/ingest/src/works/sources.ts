import type { ProviderLimit, SourceDefinition, SourceMetadata } from "../sources.ts";
import { streckenAnswerProblem, vrrAnswerProblem } from "./contract.ts";
import type { RequestPermit } from "./permit.ts";
import { exchangeStreckenInfo } from "./strecken-info.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MIB = 1024 * 1024;
/** Added to every gap, so a request that travels faster than the one before still arrives late enough. */
const MARGIN_MS = 5 * SECOND;

export const WORKS_SOURCE_IDS = [
  "strecken-info-disruptions",
  "strecken-info-works",
  "vrr-efa-notices",
] as const;

export type WorksSourceId = (typeof WORKS_SOURCE_IDS)[number];

const STRECKEN_INFO = "strecken-info.de";
const VRR = "openservice.vrr.de";

/**
 * The shortest time between two requests of a source, kept on disk by `takePermit`: current disruptions at most once
 * in 10 minutes and works once a day (strecken.info), the AddInfo request at most once a minute (VRR).
 */
export const WORKS_PERMITS: Readonly<Record<WorksSourceId, RequestPermit>> = {
  "strecken-info-disruptions": { key: "strecken-info-disruptions", gapMs: 10 * MINUTE + MARGIN_MS },
  "strecken-info-works": { key: "strecken-info-works", gapMs: DAY + MARGIN_MS },
  "vrr-efa-notices": { key: "vrr-efa", gapMs: MINUTE + MARGIN_MS },
};

export const WORKS_PROVIDER_LIMITS: Readonly<Record<string, ProviderLimit>> = {
  [STRECKEN_INFO]: { capacity: 2, refillEveryMs: 10 * MINUTE },
  [VRR]: { capacity: 1, refillEveryMs: MINUTE },
};

const STRECKEN_METADATA: SourceMetadata = {
  name: "strecken.info",
  homepageUrl: "https://strecken-info.de/",
  licence: "LicenseRef-strecken-info-permission",
  licenceUrl: null,
  attribution: "strecken.info (DB InfraGO)",
};

const VRR_METADATA: SourceMetadata = {
  name: "VRR EFA Openservice, additional information",
  homepageUrl: "https://www.opendata-oepnv.de/ht/de/organisation/verkehrsverbuende/vrr/openvrr",
  licence: "LicenseRef-vrr-efa-permission",
  licenceUrl: null,
  attribution: "Verkehrsverbund Rhein-Ruhr (VRR)",
};

const COMMON = {
  kind: "http-document",
  segmentPeriod: "day",
  headersTimeoutMs: 20 * SECOND,
  totalTimeoutMs: 45 * SECOND,
  contentType: "application/json",
  headers: {},
  secrets: [],
  redirectHosts: [],
  skipReason: null,
  jitterMs: 0,
} as const;

function streckenInfo(
  id: "strecken-info-disruptions" | "strecken-info-works",
  path: string,
  label: string,
  periodMs: number,
  offsetMs: number,
): SourceDefinition {
  return {
    ...COMMON,
    id,
    url: `https://${STRECKEN_INFO}/api/${path}`,
    provider: STRECKEN_INFO,
    periodMs,
    offsetMs,
    maxBytes: 32 * MIB,
    permit: WORKS_PERMITS[id],
    exchange: exchangeStreckenInfo,
    payloadCheck: streckenAnswerProblem,
    metadata: { ...STRECKEN_METADATA, name: `strecken.info ${label}` },
  };
}

/**
 * Two sources used with the provider's permission: the disruptions and works the map of strecken.info loads, with DB
 * named as the source, and the notices of the VRR AddInfo request. Off unless `RECORDER_WORKS=1`.
 */
export function worksSources(): SourceDefinition[] {
  return [
    streckenInfo(
      "strecken-info-disruptions",
      "stoerungen",
      "current disruptions",
      10 * MINUTE,
      4 * MINUTE,
    ),
    streckenInfo(
      "strecken-info-works",
      "baustellen",
      "construction works",
      DAY,
      4 * HOUR + 30 * MINUTE,
    ),
    {
      ...COMMON,
      id: "vrr-efa-notices",
      url: `https://${VRR}/static03/XML_ADDINFO_REQUEST?outputFormat=rapidJSON&filterPublicationStatus=current`,
      provider: VRR,
      periodMs: 10 * MINUTE,
      offsetMs: 7 * MINUTE,
      maxBytes: 32 * MIB,
      permit: WORKS_PERMITS["vrr-efa-notices"],
      payloadCheck: vrrAnswerProblem,
      metadata: VRR_METADATA,
    },
  ];
}
