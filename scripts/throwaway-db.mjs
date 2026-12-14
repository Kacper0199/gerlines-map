#!/usr/bin/env node
// Throwaway databases for the local checks, so a check never migrates or writes the shared database. A name is
// `gerlines_check_<UTC creation time>_<random>`; the database is dropped when the command ends, also on SIGINT and
// SIGTERM (forwarded to the command, which is awaited first), and every start drops the throwaway databases older
// than STALE_AFTER_MS that have no connection, which an earlier run left behind when it was killed hard. Nothing
// whose name is not a throwaway name is ever dropped. The server comes from the environment or, for the connection
// variables only, from the `.env` of this checkout or of the main checkout when a worktree has none; only loopback
// servers are accepted.
// Usage: node scripts/throwaway-db.mjs -- <command> [args...]
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { constants } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import {
  isLoopbackDatabaseUrl,
  resolveDatabaseUrl,
  withDatabase,
} from "../packages/db/src/config.ts";

export const DATABASE_KEYS = [
  "DATABASE_URL",
  "POSTGRES_HOST",
  "POSTGRES_PORT",
  "POSTGRES_USER",
  "POSTGRES_PASSWORD",
  "POSTGRES_DB",
];
export const THROWAWAY_PREFIX = "gerlines_check_";
export const STALE_AFTER_MS = 6 * 3_600_000;
const THROWAWAY_NAME = /^gerlines_check_(\d{8})t(\d{6})_([0-9a-f]{8})$/;

export function mainCheckout(root) {
  try {
    const common = execFileSync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { cwd: root, encoding: "utf8" },
    ).trim();
    return dirname(common);
  } catch {
    return root;
  }
}

export function databaseEnv(root, env = process.env) {
  const file = [join(root, ".env"), join(mainCheckout(root), ".env")].find((path) =>
    existsSync(path),
  );
  const fromFile = file ? parseEnv(readFileSync(file, "utf8")) : {};
  const picked = {};
  for (const key of DATABASE_KEYS) {
    const value = env[key] ?? fromFile[key];
    if (value !== undefined && value !== "") picked[key] = value;
  }
  return picked;
}

export function throwawayName(now = Date.now(), random = randomBytes(4).toString("hex")) {
  const stamp = new Date(now).toISOString().replace(/[-:]/g, "").slice(0, 15).toLowerCase();
  return `${THROWAWAY_PREFIX}${stamp}_${random}`;
}

export function isThrowawayName(name) {
  return createdAt(name) !== undefined;
}

export function createdAt(name) {
  const match = THROWAWAY_NAME.exec(String(name));
  if (!match) return undefined;
  const [, day = "", time = ""] = match;
  const iso = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4)}Z`;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? undefined : ms;
}

export function staleThrowaways(rows, now, maxAgeMs = STALE_AFTER_MS) {
  return rows
    .filter((row) => row.connections === 0)
    .filter((row) => {
      const created = createdAt(row.name);
      return created !== undefined && now - created > maxAgeMs;
    })
    .map((row) => row.name);
}

export async function dropThrowaway(admin, name, { force = true } = {}) {
  if (!isThrowawayName(name)) {
    throw new Error(`refusing to drop ${name}: not a throwaway database of the local checks`);
  }
  const quoted = admin.escapeIdentifier(name);
  await admin.query(`DROP DATABASE IF EXISTS ${quoted}${force ? " WITH (FORCE)" : ""}`);
}

export async function removeStale(admin, now = Date.now()) {
  const { rows } = await admin.query(
    `SELECT d.datname AS name,
            (SELECT count(*) FROM pg_stat_activity a WHERE a.datname = d.datname)::int AS connections
       FROM pg_database d
      WHERE starts_with(d.datname, $1)`,
    [THROWAWAY_PREFIX],
  );
  const dropped = [];
  for (const name of staleThrowaways(rows, now)) {
    const done = await dropThrowaway(admin, name, { force: false }).then(
      () => true,
      () => false,
    );
    if (done) dropped.push(name);
  }
  return dropped;
}

export async function openThrowaway(root, env = process.env, { log = () => undefined } = {}) {
  const serverUrl = resolveDatabaseUrl(databaseEnv(root, env));
  if (!isLoopbackDatabaseUrl(serverUrl)) {
    throw new Error("refusing a database server that is not on this machine");
  }
  const pg = createRequire(join(root, "packages/db/package.json"))("pg");
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  try {
    for (const name of await removeStale(admin))
      log(`dropped ${name}, left behind by an earlier run`);
    const name = throwawayName();
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(name)} TEMPLATE template0`);
    log(`created ${name}`);
    return {
      name,
      url: withDatabase(serverUrl, name),
      close: async () => {
        try {
          await dropThrowaway(admin, name);
          log(`dropped ${name}`);
        } finally {
          await admin.end();
        }
      },
    };
  } catch (error) {
    await admin.end();
    throw error;
  }
}

export function signalExit(signal) {
  return 128 + (constants.signals[signal] ?? 1);
}

async function main(argv) {
  const root = resolve(join(dirname(fileURLToPath(import.meta.url)), ".."));
  const separator = argv.indexOf("--");
  const command = separator >= 0 ? argv.slice(separator + 1) : argv;
  if (command.length === 0) {
    process.stderr.write("usage: node scripts/throwaway-db.mjs -- <command> [args...]\n");
    return 2;
  }
  const log = (line) => process.stdout.write(`throwaway-db: ${line}\n`);
  const database = await openThrowaway(root, process.env, { log });
  let received;
  let child;
  const forward = (signal) => {
    received = signal;
    child?.kill(signal);
  };
  process.on("SIGINT", forward);
  process.on("SIGTERM", forward);
  try {
    child = spawn(command[0] ?? "", command.slice(1), {
      cwd: root,
      stdio: "inherit",
      env: { ...process.env, DATABASE_URL: database.url, POSTGRES_DB: database.name },
    });
    const ended = await new Promise((done) => {
      child.on("error", () => done({ code: 127 }));
      child.on("exit", (code, signal) => done({ code, signal }));
    });
    if (received) return signalExit(received);
    if (ended.signal) return signalExit(ended.signal);
    return ended.code ?? 1;
  } finally {
    await database.close();
    process.off("SIGINT", forward);
    process.off("SIGTERM", forward);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
