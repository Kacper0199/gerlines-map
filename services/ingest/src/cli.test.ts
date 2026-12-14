import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type IndexState, writeIndexState } from "./storage/index-state.ts";
import { LOCK_PATH } from "./storage/paths.ts";
import { until } from "./testing/until.ts";

const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
let root: string;
let child: ChildProcess | null = null;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gerlines-cli-"));
});

afterEach(async () => {
  child?.kill("SIGKILL");
  child = null;
  await rm(root, { recursive: true, force: true });
});

/** The recorder's own process with no source at all, so nothing is fetched from any feed. */
function start(args: string[], env: Record<string, string>) {
  const out = { stdout: "", stderr: "" };
  const proc = spawn(process.execPath, [cli, ...args], {
    env: {
      PATH: process.env.PATH ?? "",
      RECORDINGS_DIR: root,
      APP_NAME: "gerlines-test",
      APP_CONTACT: "test@example.org",
      RECORDER_SOURCES: "no-such-source",
      RECORDER_HAZARDS: "0",
      RECORDER_DISK_FLOOR_GIB: "0.001",
      ...env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  proc.stdout?.on("data", (chunk) => {
    out.stdout += chunk;
  });
  proc.stderr?.on("data", (chunk) => {
    out.stderr += chunk;
  });
  const exited = new Promise<number | null>((resolve) => proc.on("exit", (code) => resolve(code)));
  child = proc;
  return { proc, out, exited };
}

const messages = (text: string) =>
  text
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => (JSON.parse(line) as { msg: string }).msg);

describe("recorder run with a database setting it refuses", { timeout: 30_000 }, () => {
  it.each([
    [{ DATABASE_URL: "mysql://u@127.0.0.1:5433/x" }],
    [{ DATABASE_URL: "postgres://u@127.0.0.1:5433/", RECORDER_MIGRATIONS: "check" }],
    [{ DATABASE_URL: "postgres://u:p@127.0.0.1:1/gerlines_unused", RECORDER_DATABASE: "of" }],
  ])("keeps recording with %j, logs it once and stops cleanly on SIGTERM", async (env) => {
    const { proc, out, exited } = start(["run"], env);

    await until(() => messages(out.stdout).includes("recorder started"), "the recorder's start");
    expect(existsSync(join(root, LOCK_PATH))).toBe(true);
    proc.kill("SIGTERM");

    expect(await exited).toBe(0);
    expect(messages(out.stderr)).toEqual([
      "database setting refused, recording continues to disk without the database index",
    ]);
    expect(messages(out.stdout)).toContain("recorder stopped");
  });
});

describe("recorder migrate", { timeout: 30_000 }, () => {
  it("refuses without a migrations folder", async () => {
    const { out, exited } = start(["migrate", "--check"], {
      DATABASE_URL: "postgres://u:p@127.0.0.1:1/gerlines_unused",
    });

    expect(await exited).toBe(1);
    expect(out.stderr).toContain("migrate needs RECORDER_MIGRATIONS_DIR");
  });

  it("is listed in the usage", async () => {
    const { out, exited } = start([], {});

    expect(await exited).toBe(0);
    expect(out.stdout).toContain("migrate [--check]");
    expect(out.stdout).toContain("RECORDER_MIGRATIONS (apply or check");
    expect(out.stdout).toContain("health [--index]");
  });
});

const literally = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

describe("recorder health and status with the index state", { timeout: 30_000 }, () => {
  const at = new Date().toISOString();
  const holdLock = (pid: number) =>
    writeFile(
      join(root, LOCK_PATH),
      JSON.stringify({ pid, host: hostname(), startedAt: at, heartbeatAt: at }),
    );
  const leaveState = (extra: Partial<IndexState> = {}) =>
    writeIndexState(root, {
      pid: 4242,
      host: hostname(),
      mode: "check",
      state: "closed",
      since: "2026-11-15T00:10:00.000Z",
      reason: "the database schema is behind this build's migrations",
      pending: [105],
      database: "db:5432/gerlines",
      unindexedSince: null,
      failingSince: null,
      failedWrites: 0,
      recoveredAt: null,
      ...extra,
    });

  it("reports alive with a fresh heartbeat, whatever the index does", async () => {
    await holdLock(4242);
    await leaveState();

    const { out, exited } = start(["health"], {});

    expect(await exited).toBe(0);
    expect(out.stdout).toMatch(/^heartbeat \d+ s ago\n$/);
  });

  it("reports not alive without a heartbeat, with or without --index", async () => {
    const plain = start(["health"], {});
    expect(await plain.exited).toBe(1);
    const index = start(["health", "--index"], {});
    expect(await index.exited).toBe(1);

    expect(plain.out.stdout).toBe("no heartbeat\n");
    expect(index.out.stdout).toBe("no heartbeat\n");
  });

  it.each([
    [
      "the gate is closed",
      {},
      "index closed since 2026-11-15T00:10:00.000Z: the database schema is behind this build's migrations (pending 105)",
    ],
    [
      "a database setting is refused",
      {
        mode: "off" as const,
        state: "refused" as const,
        reason: "database URL is not a valid URL",
      },
      "index off since 2026-11-15T00:10:00.000Z: database URL is not a valid URL",
    ],
    [
      "index writes are failing",
      {
        mode: "apply" as const,
        state: "open" as const,
        reason: null,
        pending: [],
        failingSince: "2026-11-15T00:20:00.000Z",
        failedWrites: 12,
      },
      "index writes failing since 2026-11-15T00:20:00.000Z (12 failed)",
    ],
  ])("exits 1 with --index while %s", async (_what, extra, problem) => {
    await holdLock(4242);
    await leaveState(extra);

    const { out, exited } = start(["health", "--index"], {});

    expect(await exited).toBe(1);
    expect(out.stdout).toMatch(new RegExp(`^heartbeat \\d+ s ago; ${literally(problem)}\\n$`));
  });

  it.each([
    ["an open gate", 4242, { state: "open" as const, reason: null, pending: [] }],
    ["a state another process left", 4243, {}],
  ])("exits 0 with --index with %s", async (_what, lockPid, extra) => {
    await holdLock(lockPid);
    await leaveState(extra);

    const { out, exited } = start(["health", "--index"], {});

    expect(await exited).toBe(0);
    expect(out.stdout).toMatch(/^heartbeat \d+ s ago\n$/);
  });

  it("shows the index state in status, as text and as JSON", async () => {
    await holdLock(4242);
    await leaveState();

    const text = start(["status"], {});
    expect(await text.exited).toBe(0);
    const json = start(["status", "--json"], {});
    expect(await json.exited).toBe(0);

    expect(text.out.stdout.split("\n")[0]).toBe(
      "index: CLOSED since 2026-11-15T00:10:00.000Z (check mode, db:5432/gerlines): the database schema is behind this build's migrations (pending 105)",
    );
    expect(JSON.parse(json.out.stdout).index).toMatchObject({ state: "closed", pending: [105] });
  });
});
