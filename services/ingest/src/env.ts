import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { userAgent } from "@gerlines/schema";
import packageJson from "../package.json" with { type: "json" };
import { type DbCredentials, loadDbCredentials } from "./db-apis/client.ts";
import { type ClientCertificate, loadClientCertificate } from "./fetch/client-certificate.ts";
import { jsonLogger } from "./log.ts";
import { EVENTS_PATH } from "./storage/paths.ts";

export type Env = Readonly<Record<string, string | undefined>>;

export const APP_VERSION: string = packageJson.version;

/**
 * Access to the Mobilithek DELFI GTFS-RT subscription (K3). The password stays inside `openCertificate`, so
 * the config can be logged or serialised without it.
 */
export interface MobilithekConfig {
  readonly certificatePath: string | null;
  readonly subscriptionId: string | null;
  /** The first variable that is empty, or null when all three are set. */
  readonly missing: string | null;
  readonly openCertificate: () => ClientCertificate;
}

export interface RecorderConfig {
  readonly recordingsDir: string;
  readonly userAgent: string;
  readonly appVersion: string;
  readonly otdChApiKey: string | null;
  readonly sncbApiKey: string | null;
  readonly dbCredentials: DbCredentials | null;
  readonly dbApis: boolean;
  /** The official warning and water level feeds of `hazardSources`; on unless `RECORDER_HAZARDS=0`. */
  readonly hazards: boolean;
  /** The strecken.info and VRR sources of `worksSources`; off unless `RECORDER_WORKS=1`. */
  readonly works?: boolean;
  /** The IRIS plan catch-up (`db-apis/plan-catch-up.ts`); on unless `RECORDER_IRIS_CATCH_UP=0`. */
  readonly irisCatchUp?: boolean;
  readonly mobilithek: MobilithekConfig;
  readonly diskFloorBytes: number;
  readonly maxInFlight: number;
  readonly onlySources: ReadonlySet<string> | null;
  /** `RECORDER_SOURCES_OFF`: source ids not started, checked against the configured ids at start. */
  readonly sourcesOff?: ReadonlySet<string>;
  readonly seedDir: string | null;
  readonly database: "on" | "off";
  /** Why `RECORDER_DATABASE` was not understood, when it was read leniently and taken as off. */
  readonly databaseProblem?: string | null;
  /** The optional settings that were malformed and took their default (`ConfigWarning`, no values). */
  readonly settingWarnings?: readonly ConfigWarning[];
}

const GIB = 1024 ** 3;

/**
 * An optional setting whose value was malformed: the recorder starts with the default. The value itself is never
 * kept or shown, since a pasted URL or key can land in any variable.
 */
export interface ConfigWarning {
  readonly variable: string;
  readonly expected: string;
  readonly default: string;
}

export type WarnConfig = (warning: ConfigWarning) => void;

export interface RecorderConfigOptions {
  /**
   * An unknown `RECORDER_DATABASE` turns the database off and is reported in `databaseProblem` instead of
   * refusing the start: `run` uses it, so no database setting keeps the recorder from recording.
   */
  readonly lenientDatabase?: boolean;
  /** Called once for each malformed optional setting; the recorder's `run` logs them, other commands do not. */
  readonly warn?: WarnConfig;
}

/** One JSON line on stderr, as the recorder's logger writes a warning. */
export const logConfigWarning: WarnConfig = (warning) =>
  jsonLogger(() => Date.now()).log("warn", "optional setting malformed, default used", {
    ...warning,
  });

function optional(env: Env, name: string): string | null {
  const value = env[name]?.trim();
  return value ? value : null;
}

function required(env: Env, name: string): string {
  const value = optional(env, name);
  if (value === null) {
    throw new Error(`${name} must be set`);
  }
  return value;
}

/**
 * An optional setting: unset gives the default, a value `parse` accepts gives that value, and anything else is one
 * warning and the default, so a typo in an optional switch never keeps the recorder from recording.
 */
function optionalSetting<T>(
  env: Env,
  warn: WarnConfig,
  name: string,
  spec: {
    readonly fallback: T;
    readonly fallbackText: string;
    readonly expected: string;
    readonly parse: (raw: string) => T | undefined;
  },
): T {
  const raw = optional(env, name);
  if (raw === null) return spec.fallback;
  const value = spec.parse(raw);
  if (value !== undefined) return value;
  warn({ variable: name, expected: spec.expected, default: spec.fallbackText });
  return spec.fallback;
}

const DISK_FLOOR_DEFAULT_GIB = 20;
const EVENTS_TAIL_BYTES = 64 * 1024;

/** The `floorBytes` of the last disk pause or resume in the recordings folder's event log, or null. */
export function lastDiskEventFloor(recordingsDir: string): number | null {
  let text: string;
  try {
    const handle = openSync(join(recordingsDir, EVENTS_PATH), "r");
    try {
      const size = fstatSync(handle).size;
      const length = Math.min(size, EVENTS_TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      readSync(handle, buffer, 0, length, size - length);
      text = buffer.toString("utf8");
    } finally {
      closeSync(handle);
    }
  } catch {
    return null;
  }
  for (const line of text.split("\n").reverse()) {
    let event: { type?: unknown; floorBytes?: unknown };
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    const disk = event?.type === "disk-pause" || event?.type === "disk-resume";
    if (disk && typeof event.floorBytes === "number" && event.floorBytes > 0)
      return event.floorBytes;
  }
  return null;
}

/**
 * The disk floor: `RECORDER_DISK_FLOOR_GIB`, or when that is malformed the more protective of the default and the
 * floor the recorder last used (its last disk event), so a typo never lets the recordings fill the disk further.
 */
function diskFloorBytes(env: Env, warn: WarnConfig, recordingsDir: string): number {
  const name = "RECORDER_DISK_FLOOR_GIB";
  const fallback = DISK_FLOOR_DEFAULT_GIB * GIB;
  const raw = optional(env, name);
  if (raw === null) return fallback;
  const value = Number(raw);
  if (Number.isFinite(value) && value > 0) return value * GIB;
  const floor = Math.max(fallback, lastDiskEventFloor(recordingsDir) ?? 0);
  const gib = Math.round((floor / GIB) * 100) / 100;
  warn({
    variable: name,
    expected: "a positive number",
    default:
      floor > fallback
        ? `${gib} (the floor of the last disk event, above the default of ${DISK_FLOOR_DEFAULT_GIB})`
        : String(DISK_FLOOR_DEFAULT_GIB),
  });
  return floor;
}

function positiveWholeNumber(env: Env, warn: WarnConfig, name: string, fallback: number): number {
  return optionalSetting(env, warn, name, {
    fallback,
    fallbackText: String(fallback),
    expected: "a whole number of 1 or more",
    parse: (raw) => {
      const value = Number(raw);
      return Number.isInteger(value) && value >= 1 ? value : undefined;
    },
  });
}

function optionalAbsoluteDir(env: Env, warn: WarnConfig, name: string): string | null {
  return optionalSetting<string | null>(env, warn, name, {
    fallback: null,
    fallbackText: "not set",
    expected: "an absolute path",
    parse: (raw) => (isAbsolute(raw) ? raw : undefined),
  });
}

function requiredAbsoluteDir(env: Env, name: string): string {
  const value = optional(env, name);
  if (value === null) throw new Error(`${name} must be set`);
  if (!isAbsolute(value)) throw new Error(`${name} must be an absolute path`);
  return value;
}

function switchedOn(env: Env, warn: WarnConfig, name: string, fallback: "0" | "1" = "0"): boolean {
  return optionalSetting(env, warn, name, {
    fallback: fallback === "1",
    fallbackText: fallback,
    expected: "1 or 0",
    parse: (raw) => (raw === "1" ? true : raw === "0" ? false : undefined),
  });
}

/** A relative path is taken from the workspace root (the folder with `pnpm-workspace.yaml`), as in `.env`. */
export function workspacePath(path: string, from: string = process.cwd()): string {
  if (isAbsolute(path)) return path;
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return join(dir, path);
    if (dirname(dir) === dir) return resolve(from, path);
  }
}

/** No Mobilithek access: the source is skipped. */
export const NO_MOBILITHEK: MobilithekConfig = {
  certificatePath: null,
  subscriptionId: null,
  missing: "MOBILITHEK_CERT_P12",
  openCertificate: () => {
    throw new Error("MOBILITHEK_CERT_P12 is empty");
  },
};

const MOBILITHEK_VARIABLES = [
  "MOBILITHEK_CERT_P12",
  "MOBILITHEK_CERT_PASSWORD",
  "MOBILITHEK_DELFI_RT_SUBSCRIPTION_ID",
] as const;

function loadMobilithekConfig(env: Env): MobilithekConfig {
  const path = optional(env, "MOBILITHEK_CERT_P12");
  const certificatePath = path === null ? null : workspacePath(path);
  const missing = MOBILITHEK_VARIABLES.find((name) => optional(env, name) === null) ?? null;
  return {
    certificatePath,
    subscriptionId: optional(env, "MOBILITHEK_DELFI_RT_SUBSCRIPTION_ID"),
    missing,
    openCertificate: () => {
      const password = env.MOBILITHEK_CERT_PASSWORD ?? "";
      if (certificatePath === null || password === "") {
        throw new Error("MOBILITHEK_CERT_P12 or MOBILITHEK_CERT_PASSWORD is empty");
      }
      return loadClientCertificate(certificatePath, password);
    },
  };
}

/**
 * The recorder's settings from the environment. A required one (`RECORDINGS_DIR`, and `APP_NAME` and `APP_CONTACT`
 * when the user agent is read) that is missing or malformed throws; a malformed optional one takes its default, is
 * kept in `settingWarnings` and is passed to `options.warn` once.
 */
export function loadRecorderConfig(env: Env, options: RecorderConfigOptions = {}): RecorderConfig {
  const settingWarnings: ConfigWarning[] = [];
  const warn: WarnConfig = (warning) => {
    settingWarnings.push(warning);
    options.warn?.(warning);
  };
  const recordingsDir = requiredAbsoluteDir(env, "RECORDINGS_DIR");
  const only = optional(env, "RECORDER_SOURCES");
  const databaseSetting = optional(env, "RECORDER_DATABASE") ?? "on";
  const known = databaseSetting === "on" || databaseSetting === "off";
  if (!known && !options.lenientDatabase) {
    throw new Error("RECORDER_DATABASE must be on or off");
  }
  const database = databaseSetting === "on" ? "on" : "off";
  const dbApis = switchedOn(env, warn, "RECORDER_DB_APIS");
  const hazards = switchedOn(env, warn, "RECORDER_HAZARDS", "1");
  const works = switchedOn(env, warn, "RECORDER_WORKS");
  const irisCatchUp = switchedOn(env, warn, "RECORDER_IRIS_CATCH_UP", "1");
  const diskFloor = diskFloorBytes(env, warn, recordingsDir);
  const maxInFlight = positiveWholeNumber(env, warn, "RECORDER_MAX_IN_FLIGHT", 3);
  const seedDir = optionalAbsoluteDir(env, warn, "RECORDER_SEED_DIR");
  return {
    recordingsDir,
    get userAgent() {
      return userAgent({
        appName: required(env, "APP_NAME"),
        version: APP_VERSION,
        contact: required(env, "APP_CONTACT"),
      });
    },
    appVersion: APP_VERSION,
    otdChApiKey: optional(env, "OTD_CH_API_KEY"),
    sncbApiKey: optional(env, "SNCB_API_KEY"),
    dbCredentials: dbApis ? loadDbCredentials(env) : null,
    dbApis,
    hazards,
    works,
    irisCatchUp,
    mobilithek: loadMobilithekConfig(env),
    diskFloorBytes: diskFloor,
    maxInFlight,
    onlySources: only ? new Set(only.split(",").map((id) => id.trim())) : null,
    sourcesOff: new Set(
      (optional(env, "RECORDER_SOURCES_OFF") ?? "")
        .split(",")
        .map((id) => id.trim())
        .filter((id) => id !== ""),
    ),
    seedDir,
    database,
    databaseProblem: known
      ? null
      : `RECORDER_DATABASE must be on or off, got ${shownSetting(databaseSetting)}`,
    settingWarnings,
  };
}

/** A refused switch value for a log line: a short word as typed, anything else (a pasted URL) not at all. */
export function shownSetting(value: string): string {
  return /^[A-Za-z0-9_-]{1,8}$/.test(value)
    ? JSON.stringify(value)
    : "a value that is not a switch";
}
