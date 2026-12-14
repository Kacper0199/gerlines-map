import { buildUserAgent, ConfigurationError } from "../config.ts";

export const DEFAULT_DATASET_TAG = "de-DELFI";

/**
 * Journey options the timetable carries too little data for, off unless the server lists them in
 * `JOURNEY_EXPERIMENTAL_OPTIONS` (comma list): while off the route refuses them with the reason.
 */
export const EXPERIMENTAL_JOURNEY_OPTIONS = ["bikes", "stepFree"] as const;
export type ExperimentalJourneyOption = (typeof EXPERIMENTAL_JOURNEY_OPTIONS)[number];

export interface RouterConfig {
  readonly baseUrl: string;
  readonly datasetTag: string;
  readonly userAgent: string;
  readonly journeyOptions: readonly ExperimentalJourneyOption[];
}

function readJourneyOptions(text: string | undefined): ExperimentalJourneyOption[] {
  const names = (text ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  const known: readonly string[] = EXPERIMENTAL_JOURNEY_OPTIONS;
  const unknown = names.filter((name) => !known.includes(name));
  if (unknown.length > 0) {
    throw new ConfigurationError(
      `JOURNEY_EXPERIMENTAL_OPTIONS lists ${unknown.join(", ")}; it takes ${EXPERIMENTAL_JOURNEY_OPTIONS.join(", ")}`,
    );
  }
  return [...new Set(names as ExperimentalJourneyOption[])];
}

type Environment = Readonly<Record<string, string | undefined>>;

const DATASET_TAG = /^[A-Za-z0-9-]{1,32}$/;

function parseBaseUrl(text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ConfigurationError(`ROUTER_BASE_URL is not a URL: ${text}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigurationError(`ROUTER_BASE_URL must be http or https, got ${url.protocol}`);
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ConfigurationError(
      "ROUTER_BASE_URL must not carry credentials, a query or a fragment",
    );
  }
  if (url.pathname !== "/") {
    throw new ConfigurationError(
      `ROUTER_BASE_URL must be an origin without a path, got the path ${url.pathname}`,
    );
  }
  return url.origin;
}

export function readRouterConfig(env: Environment, version: string): RouterConfig | undefined {
  const base = env.ROUTER_BASE_URL?.trim();
  if (!base) {
    return undefined;
  }
  const datasetTag = env.ROUTER_DATASET_TAG?.trim() || DEFAULT_DATASET_TAG;
  if (!DATASET_TAG.test(datasetTag)) {
    throw new ConfigurationError(`ROUTER_DATASET_TAG is not a dataset tag: ${datasetTag}`);
  }
  return {
    baseUrl: parseBaseUrl(base),
    datasetTag,
    userAgent: buildUserAgent(env, version),
    journeyOptions: readJourneyOptions(env.JOURNEY_EXPERIMENTAL_OPTIONS),
  };
}
