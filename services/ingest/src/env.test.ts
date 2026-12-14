import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type ConfigWarning,
  type Env,
  loadRecorderConfig,
  logConfigWarning,
  type RecorderConfig,
} from "./env.ts";

const GIB = 1024 ** 3;
const BASE: Env = {
  RECORDINGS_DIR: "/recordings",
  APP_NAME: "gerlines",
  APP_CONTACT: "x@example.org",
};
const PASTED_KEY = "0123456789abcdef0123456789abcdef";
const PASTED_URL = `postgres://gerlines:${PASTED_KEY}@db:5432/gerlines`;

function load(extra: Env): { config: RecorderConfig; warnings: ConfigWarning[] } {
  const warnings: ConfigWarning[] = [];
  const config = loadRecorderConfig(
    { ...BASE, ...extra },
    { warn: (warning) => warnings.push(warning) },
  );
  return { config, warnings };
}

function stderrOf(task: () => void): string[] {
  const lines: string[] = [];
  const write = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string) => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    task();
  } finally {
    process.stderr.write = write;
  }
  return lines;
}

interface OptionalCase {
  readonly variable: string;
  readonly bad: readonly string[];
  readonly good: string;
  readonly read: (config: RecorderConfig) => unknown;
  readonly fallback: unknown;
  readonly fromGood: unknown;
  /** The default as the warning names it, in the variable's own terms. */
  readonly defaultText: string;
}

const OPTIONAL: readonly OptionalCase[] = [
  {
    variable: "RECORDER_DB_APIS",
    bad: ["yes", "on", "true", "2", "1RECORDER_HAZARDS=1", PASTED_KEY],
    good: "1",
    read: (config) => config.dbApis,
    fallback: false,
    fromGood: true,
    defaultText: "0",
  },
  {
    variable: "RECORDER_HAZARDS",
    bad: ["off", "no", "false", "00", PASTED_URL],
    good: "0",
    read: (config) => config.hazards,
    fallback: true,
    fromGood: false,
    defaultText: "1",
  },
  {
    variable: "RECORDER_IRIS_CATCH_UP",
    bad: ["off", "OFF", "disabled", "-1"],
    good: "0",
    read: (config) => config.irisCatchUp,
    fallback: true,
    fromGood: false,
    defaultText: "1",
  },
  {
    variable: "RECORDER_DISK_FLOOR_GIB",
    bad: ["fifty", "-5", "0", "50GiB", "Infinity"],
    good: "50",
    read: (config) => config.diskFloorBytes,
    fallback: 20 * GIB,
    fromGood: 50 * GIB,
    defaultText: "20",
  },
  {
    variable: "RECORDER_MAX_IN_FLIGHT",
    bad: ["three", "0", "0.5", "-2", "2.5"],
    good: "4",
    read: (config) => config.maxInFlight,
    fallback: 3,
    fromGood: 4,
    defaultText: "3",
  },
  {
    variable: "RECORDER_SEED_DIR",
    bad: ["data/inputs", "./seed", "~/seed", PASTED_URL],
    good: "/seed",
    read: (config) => config.seedDir,
    fallback: null,
    fromGood: "/seed",
    defaultText: "not set",
  },
];

describe("optional settings never stop the recorder", () => {
  for (const option of OPTIONAL) {
    it(`${option.variable}: a malformed value is one warning, kept in the config, and the default`, () => {
      expect(option.read(load({}).config)).toEqual(option.fallback);
      expect(load({}).warnings).toEqual([]);
      expect(load({}).config.settingWarnings).toEqual([]);
      const good = load({ [option.variable]: option.good });
      expect(option.read(good.config)).toEqual(option.fromGood);
      expect(good.warnings).toEqual([]);
      for (const value of option.bad) {
        const { config, warnings } = load({ [option.variable]: value });
        expect(option.read(config), value).toEqual(option.fallback);
        expect(warnings, value).toEqual([
          { variable: option.variable, expected: expect.any(String), default: option.defaultText },
        ]);
        expect(config.settingWarnings).toEqual(warnings);
      }
    });
  }

  it("keeps one warning per malformed setting when several are wrong, and still starts", () => {
    const { config, warnings } = load({
      RECORDER_IRIS_CATCH_UP: "off",
      RECORDER_HAZARDS: "no",
      RECORDER_MAX_IN_FLIGHT: "0",
    });
    expect(warnings.map((warning) => warning.variable)).toEqual([
      "RECORDER_HAZARDS",
      "RECORDER_IRIS_CATCH_UP",
      "RECORDER_MAX_IN_FLIGHT",
    ]);
    expect(config.irisCatchUp).toBe(true);
    expect(config.hazards).toBe(true);
    expect(config.maxInFlight).toBe(3);
  });
});

describe("a malformed setting's value is never shown", () => {
  it("leaves a pasted database URL or key out of the warning, the config's warnings and the log line", () => {
    const env = { ...BASE, RECORDER_HAZARDS: PASTED_URL, RECORDER_DB_APIS: PASTED_KEY };
    let config: RecorderConfig | null = null;
    const lines = stderrOf(() => {
      config = loadRecorderConfig(env, { warn: logConfigWarning });
    });
    expect(lines).toHaveLength(2);
    const shown = `${lines.join("")}${JSON.stringify(config)}`;
    expect(shown).not.toContain(PASTED_KEY);
    expect(shown).not.toContain("postgres://");
    expect(shown).not.toContain("0123456789abcdef");
    expect(JSON.parse(lines[0] ?? "{}")).toEqual({
      time: expect.any(String),
      level: "warn",
      msg: "optional setting malformed, default used",
      variable: "RECORDER_DB_APIS",
      expected: "1 or 0",
      default: "0",
    });
  });

  it("logs nothing unless asked to, so commands that run every minute (the health check) do not repeat it", () => {
    let config: RecorderConfig | null = null;
    const lines = stderrOf(() => {
      config = loadRecorderConfig({ ...BASE, RECORDER_IRIS_CATCH_UP: "off" });
    });
    expect(lines).toEqual([]);
    expect((config as RecorderConfig | null)?.settingWarnings).toEqual([
      { variable: "RECORDER_IRIS_CATCH_UP", expected: "1 or 0", default: "1" },
    ]);
  });
});

describe("a malformed RECORDER_DISK_FLOOR_GIB never lowers the disk floor", () => {
  let recordings = "";
  beforeEach(async () => {
    recordings = await mkdtemp(join(tmpdir(), "gerlines-env-floor-"));
  });
  afterEach(async () => {
    await rm(recordings, { recursive: true, force: true });
  });

  const events = (...lines: readonly unknown[]) =>
    writeFile(
      join(recordings, "recorder-events.jsonl"),
      `${lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n")}\n`,
    );
  const floorWith = (value: string) => {
    const warnings: ConfigWarning[] = [];
    const config = loadRecorderConfig(
      { ...BASE, RECORDINGS_DIR: recordings, RECORDER_DISK_FLOOR_GIB: value },
      { warn: (warning) => warnings.push(warning) },
    );
    return { gib: config.diskFloorBytes / GIB, warnings };
  };

  it("keeps the floor of the last disk event when it is higher than the default", async () => {
    await events(
      { v: 1, type: "disk-pause", at: "2026-11-12T08:35:50Z", freeBytes: 1, floorBytes: 55 * GIB },
      { v: 1, type: "disk-resume", at: "2026-11-14T21:24:30Z", freeBytes: 2, floorBytes: 50 * GIB },
      { v: 1, type: "mode", mode: "full", at: "2026-11-14T21:24:30Z" },
    );
    const { gib, warnings } = floorWith("50GiB");
    expect(gib).toBe(50);
    expect(warnings).toEqual([
      {
        variable: "RECORDER_DISK_FLOOR_GIB",
        expected: "a positive number",
        default: "50 (the floor of the last disk event, above the default of 20)",
      },
    ]);
  });

  it("keeps the default when it is higher, when there is no event, and skips a broken line", async () => {
    expect(floorWith("fifty").gib).toBe(20);
    await events({ v: 1, type: "disk-resume", floorBytes: 10 * GIB }, "{not json");
    expect(floorWith("fifty").gib).toBe(20);
    await events({ v: 1, type: "disk-resume", floorBytes: 60 * GIB }, "{not json");
    expect(floorWith("0").gib).toBe(60);
    expect(floorWith("45").gib).toBe(45);
  });
});

describe("RECORDER_DATABASE keeps its own rule", () => {
  it("is not one of the lenient settings: a malformed value never turns the database on with a warning", () => {
    expect(load({ RECORDER_DATABASE: "off" }).config.database).toBe("off");
    expect(load({}).config.database).toBe("on");
    for (const value of ["of", "0", "disabled", PASTED_URL]) {
      expect(() => load({ RECORDER_DATABASE: value }), value).toThrow(
        /^RECORDER_DATABASE must be on or off$/,
      );
      const warnings: ConfigWarning[] = [];
      const lenient = loadRecorderConfig(
        { ...BASE, RECORDER_DATABASE: value },
        { lenientDatabase: true, warn: (warning) => warnings.push(warning) },
      );
      expect(lenient.database, value).toBe("off");
      expect(lenient.databaseProblem, value).toMatch(/^RECORDER_DATABASE must be on or off, got /);
      expect(lenient.databaseProblem, value).not.toContain(PASTED_KEY);
      expect(warnings, value).toEqual([]);
      expect(lenient.settingWarnings, value).toEqual([]);
    }
  });
});

describe("required settings still fail loudly", () => {
  it("refuses a start without RECORDINGS_DIR, or with a relative one", () => {
    expect(() => loadRecorderConfig({})).toThrow(/RECORDINGS_DIR must be set/);
    expect(() => loadRecorderConfig({ RECORDINGS_DIR: "data/recordings" })).toThrow(
      /RECORDINGS_DIR must be an absolute path/,
    );
  });

  it("refuses the user agent without APP_NAME or APP_CONTACT", () => {
    const config = loadRecorderConfig({ RECORDINGS_DIR: "/recordings" });
    expect(() => config.userAgent).toThrow(/APP_NAME must be set/);
    const named = loadRecorderConfig({ RECORDINGS_DIR: "/recordings", APP_NAME: "gerlines" });
    expect(() => named.userAgent).toThrow(/APP_CONTACT must be set/);
  });
});
