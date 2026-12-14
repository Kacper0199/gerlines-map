import { userAgent } from "@gerlines/schema";

export const SERVER_NAME = "gerlines";
export const SERVER_VERSION = "0.1.0";

export const DEFAULT_API_URL = "http://127.0.0.1:8787";
export const DEFAULT_CALL_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_CALLS_IN_FLIGHT = 4;

const CALL_TIMEOUT_RANGE = { min: 1_000, max: 120_000 } as const;
const CALLS_IN_FLIGHT_RANGE = { min: 1, max: 16 } as const;

/** Transports this server offers; HTTP is not built (see the package README). */
export const TRANSPORTS = ["stdio"] as const;
export type Transport = (typeof TRANSPORTS)[number];

export interface ServerConfig {
  /** Origin of the GerLines API, such as `http://127.0.0.1:8787`. */
  readonly apiUrl: string;
  readonly transport: Transport;
  /** `<APP_NAME>/<version> (+<APP_CONTACT>)` when both are set, else none. */
  readonly userAgent: string | undefined;
  /** Longest a tool call may take, its API requests included. */
  readonly callTimeoutMs: number;
  /** Most tool calls of one session that run at the same time. */
  readonly maxCallsInFlight: number;
  /** One JSON line per tool call on stderr. */
  readonly log: boolean;
}

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

type Environment = Readonly<Record<string, string | undefined>>;

function value(env: Environment, name: string): string | undefined {
  const raw = env[name]?.trim();
  return raw ? raw : undefined;
}

function apiUrlOf(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError("GERLINES_API_URL is not a URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ConfigError("GERLINES_API_URL must be an http or https URL");
  }
  if (url.username || url.password) {
    throw new ConfigError("GERLINES_API_URL must not carry a user name or password");
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new ConfigError(
      "GERLINES_API_URL must be the API's origin only, without a path, query or fragment",
    );
  }
  return url.origin;
}

function integerOf(
  env: Environment,
  name: string,
  fallback: number,
  range: { min: number; max: number },
): number {
  const raw = value(env, name);
  if (raw === undefined) return fallback;
  if (!/^\d{1,7}$/.test(raw)) throw new ConfigError(`${name} must be a whole number`);
  const number = Number(raw);
  if (number < range.min || number > range.max) {
    throw new ConfigError(`${name} must be between ${range.min} and ${range.max}`);
  }
  return number;
}

function transportOf(raw: string | undefined): Transport {
  if (raw === undefined) return "stdio";
  const transport = TRANSPORTS.find((candidate) => candidate === raw.toLowerCase());
  if (!transport) {
    throw new ConfigError(`GERLINES_MCP_TRANSPORT must be one of: ${TRANSPORTS.join(", ")}`);
  }
  return transport;
}

function userAgentOf(env: Environment): string | undefined {
  const appName = value(env, "APP_NAME");
  const contact = value(env, "APP_CONTACT");
  if (appName === undefined && contact === undefined) return undefined;
  if (appName === undefined || contact === undefined) {
    throw new ConfigError("APP_NAME and APP_CONTACT must be set together, or neither");
  }
  try {
    return userAgent({ appName, version: SERVER_VERSION, contact });
  } catch (error) {
    throw new ConfigError(
      `APP_NAME or APP_CONTACT cannot form a User-Agent: ${(error as Error).message}`,
    );
  }
}

function logOf(raw: string | undefined): boolean {
  if (raw === undefined || raw.toLowerCase() === "on") return true;
  if (raw.toLowerCase() === "off") return false;
  throw new ConfigError("GERLINES_MCP_LOG must be on or off");
}

/** The configuration from the environment; nothing in it is a secret. */
export function readConfig(env: Environment): ServerConfig {
  return {
    apiUrl: apiUrlOf(value(env, "GERLINES_API_URL") ?? DEFAULT_API_URL),
    transport: transportOf(value(env, "GERLINES_MCP_TRANSPORT")),
    userAgent: userAgentOf(env),
    callTimeoutMs: integerOf(
      env,
      "GERLINES_MCP_CALL_TIMEOUT_MS",
      DEFAULT_CALL_TIMEOUT_MS,
      CALL_TIMEOUT_RANGE,
    ),
    maxCallsInFlight: integerOf(
      env,
      "GERLINES_MCP_MAX_CALLS",
      DEFAULT_MAX_CALLS_IN_FLIGHT,
      CALLS_IN_FLIGHT_RANGE,
    ),
    log: logOf(value(env, "GERLINES_MCP_LOG")),
  };
}
