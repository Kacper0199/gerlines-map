import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));
const PASTED_KEY = "0123456789abcdef0123456789abcdef";
const PASTED_URL = `postgres://gerlines:${PASTED_KEY}@db:5432/gerlines`;

interface Run {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

let root = "";

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gerlines-cli-settings-"));
  const now = new Date().toISOString();
  await writeFile(
    join(root, ".recorder.lock"),
    JSON.stringify({ pid: 1, host: "test", startedAt: now, heartbeatAt: now }),
  );
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function cli(args: readonly string[], extra: Record<string, string>): Promise<Run> {
  const env = {
    PATH: process.env.PATH ?? "",
    RECORDINGS_DIR: root,
    RECORDER_DATABASE: "off",
    RECORDER_DISK_FLOOR_GIB: "0.001",
    ...extra,
  };
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [CLI, ...args],
      { env, timeout: 60_000 },
      (error, stdout, stderr) => {
        const code = error && typeof error.code === "number" ? error.code : 0;
        resolve({ code, stdout, stderr });
      },
    );
  });
}

const MALFORMED = { RECORDER_DB_APIS: "yes", RECORDER_SEED_DIR: PASTED_URL };

describe("a malformed optional setting stays visible after the start", () => {
  it("makes health --index name it and fail while the heartbeat is fresh, leaves plain health alive, and logs no warning line", async () => {
    for (const args of [["health"], ["health", "--index"]]) {
      const healthy = await cli(args, {});
      expect(healthy.code, args.join(" ")).toBe(0);
      expect(healthy.stdout, args.join(" ")).toMatch(/^heartbeat \d+ s ago\n$/);
    }
    const alive = await cli(["health"], MALFORMED);
    expect(alive.code).toBe(0);
    expect(alive.stdout).toMatch(/^heartbeat \d+ s ago\n$/);
    const malformed = await cli(["health", "--index"], MALFORMED);
    expect(malformed.code).toBe(1);
    expect(malformed.stdout).toMatch(
      /^heartbeat \d+ s ago; optional settings malformed, defaults used: RECORDER_DB_APIS \(expected 1 or 0, default 0\), RECORDER_SEED_DIR \(expected an absolute path, default not set\)\n$/,
    );
    for (const run of [alive, malformed]) {
      expect(run.stderr).not.toContain("optional setting malformed");
      expect(`${run.stdout}${run.stderr}`).not.toContain(PASTED_KEY);
    }
  }, 60_000);

  it("reads RECORDER_DATABASE in health as run does: alive with a malformed value, the problem under --index", async () => {
    for (const value of ["of", PASTED_URL]) {
      const alive = await cli(["health"], { RECORDER_DATABASE: value });
      expect(alive.code, value).toBe(0);
      expect(alive.stdout, value).toMatch(/^heartbeat \d+ s ago\n$/);
      const index = await cli(["health", "--index"], { RECORDER_DATABASE: value });
      expect(index.code, value).toBe(1);
      expect(index.stdout, value).toMatch(
        /^heartbeat \d+ s ago; RECORDER_DATABASE must be on or off, got (?:"of"|a value that is not a switch)\n$/,
      );
      expect(`${alive.stdout}${alive.stderr}${index.stdout}${index.stderr}`).not.toContain(
        PASTED_KEY,
      );
    }
  }, 60_000);

  it("shows it in status, as a JSON field and as a text line, never with its value", async () => {
    const json = await cli(["status", "--json", "--days", "1"], MALFORMED);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.stdout).settings).toEqual({
      malformed: [
        { variable: "RECORDER_DB_APIS", expected: "1 or 0", default: "0" },
        { variable: "RECORDER_SEED_DIR", expected: "an absolute path", default: "not set" },
      ],
    });
    const text = await cli(["status", "--days", "1"], MALFORMED);
    expect(text.stdout).toContain(
      "optional settings malformed, defaults used: RECORDER_DB_APIS (expected 1 or 0, default 0)",
    );
    for (const run of [json, text]) {
      expect(`${run.stdout}${run.stderr}`).not.toContain(PASTED_KEY);
      expect(run.stderr).not.toContain("optional setting malformed");
    }
    const clean = await cli(["status", "--json", "--days", "1"], {});
    expect(JSON.parse(clean.stdout).settings).toEqual({ malformed: [] });
  }, 60_000);
});
