import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { resolveDatabaseUrl } from "../packages/db/src/config.ts";
import {
  createdAt,
  databaseEnv,
  dropThrowaway,
  isThrowawayName,
  openThrowaway,
  STALE_AFTER_MS,
  signalExit,
  staleThrowaways,
  throwawayName,
} from "./throwaway-db.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("throwaway database names", () => {
  it("carry their creation time and a random part", () => {
    const name = throwawayName(Date.parse("2026-11-12T23:15:07Z"), "0a1b2c3d");
    assert.equal(name, "gerlines_check_20261112t231507_0a1b2c3d");
    assert.equal(createdAt(name), Date.parse("2026-11-12T23:15:07Z"));
    assert.match(throwawayName(), /^gerlines_check_\d{8}t\d{6}_[0-9a-f]{8}$/);
  });

  it("are the only names the checks accept as their own", () => {
    for (const name of [
      "gerlines",
      "gerlines_test_0a1b2c3d4e5f",
      "gerlines_test182",
      "gerlines_check_23d171f82345",
      "gerlines_check_20261112t231507_0a1b2c3d; drop database gerlines",
      "gerlines_check_20261112T231507_0a1b2c3d",
      "gerlines_check_20261399t999999_0a1b2c3d",
      "xgerlines_check_20261112t231507_0a1b2c3d",
    ]) {
      assert.equal(isThrowawayName(name), false, name);
    }
    assert.equal(isThrowawayName("gerlines_check_20261112t231507_0a1b2c3d"), true);
  });

  it("are stale only when older than the limit and unconnected", () => {
    const now = Date.parse("2026-11-12T23:00:00Z");
    const old = throwawayName(now - STALE_AFTER_MS - 1000, "00000001");
    const busy = throwawayName(now - STALE_AFTER_MS - 1000, "00000002");
    const young = throwawayName(now - 60_000, "00000003");
    const rows = [
      { name: old, connections: 0 },
      { name: busy, connections: 1 },
      { name: young, connections: 0 },
      { name: "gerlines", connections: 0 },
      { name: "gerlines_check_23d171f82345", connections: 0 },
    ];
    assert.deepEqual(staleThrowaways(rows, now), [old]);
  });
});

describe("dropping", () => {
  it("refuses any database that is not a throwaway one and sends nothing", async () => {
    const sent = [];
    const admin = { escapeIdentifier: (name) => `"${name}"`, query: async (sql) => sent.push(sql) };
    for (const name of ["gerlines", "gerlines_test_0a1b2c3d4e5f", "postgres"]) {
      await assert.rejects(dropThrowaway(admin, name), /refusing to drop/);
    }
    assert.deepEqual(sent, []);
    await dropThrowaway(admin, "gerlines_check_20261112t231507_0a1b2c3d");
    assert.deepEqual(sent, [
      'DROP DATABASE IF EXISTS "gerlines_check_20261112t231507_0a1b2c3d" WITH (FORCE)',
    ]);
  });

  it("maps a signal to its shell exit code", () => {
    assert.equal(signalExit("SIGINT"), 130);
    assert.equal(signalExit("SIGTERM"), 143);
  });
});

describe("on the project database server", () => {
  const serverUrl = resolveDatabaseUrl(databaseEnv(root, {}));
  const pg = createRequire(join(root, "packages/db/package.json"))("pg");
  let admin;
  let reachable = false;

  before(async () => {
    admin = new pg.Client({ connectionString: serverUrl, connectionTimeoutMillis: 2000 });
    reachable = await admin.connect().then(
      () => true,
      () => false,
    );
    if (!reachable && process.env.GERLINES_DB_TESTS === "required") {
      throw new Error("the database server is not reachable and database tests are required");
    }
  });

  after(async () => {
    if (reachable) await admin.end();
  });

  const exists = async (name) =>
    (await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [name])).rowCount === 1;

  function runWrapped(child) {
    const run = spawn("node", ["scripts/throwaway-db.mjs", "--", ...child], {
      cwd: root,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    run.stdout.on("data", (chunk) => {
      output += chunk;
    });
    run.stderr.on("data", (chunk) => {
      output += chunk;
    });
    const created = new Promise((done) => {
      const timer = setInterval(() => {
        const name = /created (gerlines_check_\S+)/.exec(output)?.[1];
        if (name) {
          clearInterval(timer);
          done(name);
        }
      }, 50);
    });
    const ended = new Promise((done) => run.on("exit", (code) => done(code)));
    return { run, created, ended, output: () => output };
  }

  const sleeper = ["node", "-e", "setTimeout(() => {}, 30000)"];

  it("drops its database when the process group gets SIGINT, and exits 130", async (t) => {
    if (!reachable) return t.skip("no database server");
    const wrapped = runWrapped(sleeper);
    const name = await wrapped.created;
    assert.equal(await exists(name), true);
    process.kill(-wrapped.run.pid, "SIGINT");
    assert.equal(await wrapped.ended, 130);
    assert.match(wrapped.output(), new RegExp(`dropped ${name}`));
    assert.equal(await exists(name), false);
  });

  it("forwards SIGTERM to its command, drops its database and exits 143", async (t) => {
    if (!reachable) return t.skip("no database server");
    const wrapped = runWrapped(sleeper);
    const name = await wrapped.created;
    wrapped.run.kill("SIGTERM");
    assert.equal(await wrapped.ended, 143);
    assert.equal(await exists(name), false);
  });

  it("passes the command's exit code through and drops its database", async (t) => {
    if (!reachable) return t.skip("no database server");
    const wrapped = runWrapped(["node", "-e", "setTimeout(() => process.exit(3), 300)"]);
    const name = await wrapped.created;
    assert.equal(await wrapped.ended, 3);
    assert.equal(await exists(name), false);
  });

  it("drops stale throwaway databases at start and leaves every other name alone", async (t) => {
    if (!reachable) return t.skip("no database server");
    const stale = throwawayName(Date.now() - STALE_AFTER_MS - 60_000);
    const keep = "gerlines_check_keep_wp182";
    for (const name of [stale, keep]) {
      await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(name)} TEMPLATE template0`);
    }
    const lines = [];
    try {
      const database = await openThrowaway(root, {}, { log: (line) => lines.push(line) });
      await database.close();
      assert.ok(
        lines.includes(`dropped ${stale}, left behind by an earlier run`),
        lines.join("\n"),
      );
      assert.equal(await exists(stale), false);
      assert.equal(await exists(keep), true);
      assert.equal(await exists(database.name), false);
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(stale)}`);
      await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(keep)}`);
    }
  });
});
