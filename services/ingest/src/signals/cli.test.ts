import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "gerlines-signals-cli-"));

afterAll(() => rmSync(root, { recursive: true, force: true }));

/** How long one run of the command may take: a fresh Node process that loads the command's modules, 0.3 to 1.1 s alone. */
const RUN_LIMIT_MS = 30_000;

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs the command with no database reachable: a refusal must come before any connection. */
function parse(args: string[], key: string): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, "parse", "--from", "2026-11-11", ...args], {
      env: {
        PATH: process.env.PATH ?? "",
        RECORDINGS_DIR: root,
        SIGNALS_NOTICE_KEY: key,
        DATABASE_URL: "postgres://nobody@127.0.0.1:1/gerlines_test124n",
      },
      timeout: RUN_LIMIT_MS,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

describe("signals parse without SIGNALS_NOTICE_KEY", {
  timeout: RUN_LIMIT_MS + 5_000,
}, () => {
  it.each([
    ["no key", ""],
    ["a short key", "short"],
  ])(
    "refuses IRIS answers with %s with a clear message and a non-zero exit, before it opens the database",
    async (_, key) => {
      const result = await parse([], key);
      expect(result.status).toBe(2);
      expect(result.stderr).toContain(
        "SIGNALS_NOTICE_KEY is not set or shorter than 32 characters",
      );
      expect(result.stderr).toContain("--only fasta");
      expect(result.stdout).toBe("");
    },
  );

  it("goes on to the database for lift states alone", async () => {
    const result = await parse(["--only", "fasta"], "");
    expect(result.status).toBe(1);
    expect(result.stderr).not.toContain("SIGNALS_NOTICE_KEY");
    expect(result.stderr).toContain("signals command failed");
  });
});
