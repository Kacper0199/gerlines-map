#!/usr/bin/env node
// Older code on the newer schema: the writer tests of the comparison base run against HEAD's migrations, the state of
// a running recorder or API beside a database that newer code has migrated (packages/db/README.md, "Migration
// safety").
//   1. HEAD's migrations, plus --seed files numbered after them, are copied to a temporary folder, and HEAD's runner
//      migrates a fresh throwaway database with them.
//   2. The base is checked out into a temporary git worktree (or taken from --base-dir) with its own dependencies. Its
//      runner is asked to migrate that database with the base's own migrations, as an older recorder does at start;
//      the answer is printed. It refuses when the database holds migrations it does not know, and the smoke fails
//      only when it would apply migrations of its own.
//   3. The base's migrations folder is replaced by HEAD's, and the base's writer tests (WRITER_CHECKS) run: each
//      creates its own database from template0 and migrates it with HEAD's files, so the base's code writes into
//      HEAD's schema, never into its own.
// Nothing runs when the base holds the same migration files. The throwaway database is dropped and the worktree
// removed at the end, also on a failure and on SIGINT or SIGTERM. A signal lets the running base tests finish, so
// they drop the databases they made, and stops before the next step; a second signal stops them at once and names
// the gerlines_test_ databases that appeared meanwhile.
// Usage: node scripts/smoke-previous-schema.mjs [--base <ref> | --base-dir <checkout>] [--seed <file.sql>]...
//          [--db-prefix gerlines_<word>_] [--plan]
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CheckUsageError, repoRoot, resolveBase } from "./check.mjs";
import { MIGRATIONS_DIR, pad, parseFileName } from "./lint-migrations.mjs";
import { escapeRegExp, isIntegration, loadQuarantine } from "./quarantine.mjs";
import { DATABASE_KEYS, databaseEnv, signalExit } from "./throwaway-db.mjs";

export const DEFAULT_PREFIX = "gerlines_smoke_";
export const STALE_AFTER_MS = 6 * 3_600_000;
const PREFIX = /^gerlines_[a-z0-9]+_$/;
const TEST_TIMEOUT = "120000";

const EXTENDS = "which any newer schema extends";

export const SCHEMA_TEST_SKIPS = [
  {
    name: "creates exactly the expected tables and the realtime hypertables",
    why: `lists the base's own tables, ${EXTENDS}`,
  },
  {
    name: "moves realtime chunks to the columnstore two days after their range, in day chunks",
    why: "reads a columnstore policy setting, configuration rather than a write",
  },
  {
    name: "moves the rollups to the columnstore: level 1 in day chunks after 3 days, segment_day after 35, the rest after 14",
    why: "reads columnstore policy settings, configuration rather than writes",
  },
  {
    name: "creates exactly the expected constraints",
    why: `lists the base's own constraints, ${EXTENDS}`,
  },
  { name: "creates exactly the expected indexes", why: `lists the base's own indexes, ${EXTENDS}` },
  {
    name: "stores stop geometry as points in EPSG:4326",
    why: `lists every geometry column of the base exactly, ${EXTENDS}`,
  },
  {
    name: "matches the committed Kysely types",
    why: `compares the base's generated types with the schema, ${EXTENDS}`,
  },
  {
    name: "refuses to run when an applied migration file changed",
    why: "tests the runner with a probe migration",
  },
  {
    name: "rolls back a failing migration completely",
    why: "tests the runner with a probe migration",
  },
  {
    name: "rolls back a migration whose history row cannot be written",
    why: "tests the runner with a probe migration",
  },
  { name: "refuses to run while another run holds the lock", why: "tests the runner's lock" },
  {
    name: "runs a no-transaction migration statement by statement and records it",
    why: "tests the runner with a probe migration",
  },
  {
    name: "applies each migration once when two runs start together on a fresh database",
    why: "tests the runner's lock",
  },
  {
    name: "guards archived days against a level-1 rebuild and against rolling back 0096",
    why: "rolls the base's own 0096 back",
  },
  { name: "rolls back one step at a time", why: "tests the down migrations of the base's list" },
  { name: "migrates all the way down to an empty public schema", why: "tests the down migrations" },
  { name: "migrates up again after a full rollback", why: "tests the down migrations" },
];

export const SCHEMA_SUITE = "schema migrations against a throwaway database";

export const SIGNALS_SUITE = "signals parse against a throwaway database";

export const OLDER_PARSER_SUITE =
  "a database an older parser filled while IRIS 13 and 67 were harmless causes (D-103)";

const HAND_CHANGED_MAP =
  "changes cause_map by hand (a looser version of a neutral value, a removed row) to make it differ from the parser's; from 0111 on the database refuses those changes, and the parser's own check is unchanged";
const OLDER_PARSER_ROWS =
  "stores IRIS 13 and 67 outside the neutral kind, as a parser from before 0106 would; refusing exactly that write is what 0111 is for";

/** A skip names a test of `SIGNALS_SUITE` unless it carries the suite it stands in. */
export const SIGNALS_TEST_SKIPS = [
  {
    name: "seeds the cause tables exactly as the code maps causes",
    why: "pins the cause_map rows its own code seeds (117 at 0104); a newer migration adds rows (0105 maps MEDIZINISCHER_NOTFALL, 0106 adds version 2 rows for IRIS 13 and 67), and the base's writers never read cause_map",
  },
  {
    name: "refuses to write notices into a database whose cause map differs from its own, and parses lift states alone",
    why: HAND_CHANGED_MAP,
  },
  {
    name: "checks the cause map again under a share lock in the write, so a map changed after the first check refuses it",
    why: HAND_CHANGED_MAP,
  },
  {
    suite: OLDER_PARSER_SUITE,
    name: "holds the stored rows of 13 and 67 to the neutral class in both views before the days are parsed again",
    why: OLDER_PARSER_ROWS,
  },
  {
    suite: OLDER_PARSER_SUITE,
    name: "leaves no code, version or plain id of 13 and 67 once the day is parsed again, as a fresh database holds it",
    why: OLDER_PARSER_ROWS,
  },
];

export const WRITER_CHECKS = [
  {
    dir: "packages/db",
    file: "src/schema.integration.test.ts",
    writes:
      "the rows every writer stores (provenance, recorder segments and gaps, stops, id map, catalogue, timetable, shapes, attributions, station tiers, reference areas, warnings) and the constraints that refuse broken ones",
    suite: SCHEMA_SUITE,
    skip: SCHEMA_TEST_SKIPS,
  },
  {
    dir: "services/ingest",
    file: "src/reindex.integration.test.ts",
    writes:
      "the recorder's index: source, ingest_run, raw_object, raw_object_segment, recording_gap",
  },
  {
    dir: "services/ingest",
    file: "src/recorder/cold-start.integration.test.ts",
    writes: "the recorder's run row and first object at a cold start, and its pool",
  },
  {
    dir: "services/ingest",
    file: "src/realtime/writer.integration.test.ts",
    writes: "the realtime writer: payloads, events, staged rebuilds, quality counters",
  },
  {
    dir: "services/ingest",
    file: "src/realtime/fold-sources.integration.test.ts",
    writes: "the realtime fold sources",
  },
  {
    dir: "services/ingest",
    file: "src/signals/signals.integration.test.ts",
    writes: "the signals writers: notices, causes, lift states",
    suite: SIGNALS_SUITE,
    skip: SIGNALS_TEST_SKIPS,
  },
  {
    dir: "services/ingest",
    file: "src/signals/warnings/warnings.integration.test.ts",
    writes: "the warnings writer: versions, texts, cells",
  },
];

export class SmokeError extends Error {}

export function parseArgs(argv) {
  const args = { seeds: [], prefix: DEFAULT_PREFIX, plan: argv.includes("--plan") };
  const keys = { "--base": "base", "--base-dir": "baseDir", "--db-prefix": "prefix" };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--plan") continue;
    const value = argv[i + 1];
    if (!(flag in keys) && flag !== "--seed") throw new CheckUsageError(`unknown option ${flag}`);
    if (value === undefined || value.startsWith("--"))
      throw new CheckUsageError(`${flag} needs a value`);
    if (flag === "--seed") args.seeds.push(value);
    else args[keys[flag]] = value;
    i += 1;
  }
  if (args.base && args.baseDir) throw new CheckUsageError("pass --base or --base-dir, not both");
  if (!PREFIX.test(args.prefix)) {
    throw new CheckUsageError(`--db-prefix must look like gerlines_<word>_, got ${args.prefix}`);
  }
  return args;
}

export function databaseName(prefix, now = Date.now(), random = randomBytes(4).toString("hex")) {
  const stamp = new Date(now).toISOString().replace(/[-:]/g, "").slice(0, 15).toLowerCase();
  return `${prefix}${stamp}_${random}`;
}

function namePattern(prefix) {
  return new RegExp(`^${escapeRegExp(prefix)}(\\d{8})t(\\d{6})_[0-9a-f]{8}$`);
}

export function createdAt(prefix, name) {
  const match = namePattern(prefix).exec(String(name));
  if (!match) return undefined;
  const [, day = "", time = ""] = match;
  const iso = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4)}Z`;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? undefined : ms;
}

export function staleDatabases(prefix, rows, now, maxAgeMs = STALE_AFTER_MS) {
  return rows
    .filter((row) => row.connections === 0)
    .filter((row) => {
      const created = createdAt(prefix, row.name);
      return created !== undefined && now - created > maxAgeMs;
    })
    .map((row) => row.name);
}

export function migrationFiles(dir) {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

export function assembleMigrations(headDir, seeds, outDir) {
  mkdirSync(outDir, { recursive: true });
  const names = migrationFiles(headDir);
  for (const name of names) copyFileSync(join(headDir, name), join(outDir, name));
  const newest = Math.max(0, ...names.map((name) => parseFileName(name)?.version ?? 0));
  const seeded = seeds.map((seed, index) => {
    const stem = `${pad(newest + 1 + index)}_smoke_seed_${index + 1}`;
    copyFileSync(seed, join(outDir, `${stem}.up.sql`));
    writeFileSync(join(outDir, `${stem}.down.sql`), "SELECT 1;\n");
    return stem;
  });
  return { names: migrationFiles(outDir), seeded };
}

export function sameMigrations(dirA, dirB) {
  const a = migrationFiles(dirA);
  const b = migrationFiles(dirB);
  if (a.join("\n") !== b.join("\n")) return false;
  return a.every((name) => readFileSync(join(dirA, name)).equals(readFileSync(join(dirB, name))));
}

export function runnerVerdict({ status, output }) {
  const unknown = /applied migration (\d+) (\S+) has no file/.exec(output);
  if (status === 0 && /nothing to apply/.test(output)) {
    return { ok: true, text: "the base's runner finds nothing to apply" };
  }
  if (status !== 0 && unknown) {
    return {
      ok: true,
      text: `the base's runner refuses and applies nothing (applied migration ${unknown[1]} ${unknown[2]} has no file); an older recorder logs "migrations not applied, recording continues" and keeps writing, which the writer tests below repeat`,
    };
  }
  if (status === 0 && /^applied /m.test(output)) {
    return {
      ok: false,
      text: "the base's runner applied migrations of its own onto HEAD's schema: HEAD lacks or renumbered a migration of the base",
    };
  }
  const tail = output.trim().split("\n").slice(-3).join(" | ");
  return { ok: false, text: `the base's runner ended with exit ${status}: ${tail}` };
}

export function skipPattern(exact, quarantined = []) {
  if (exact.length + quarantined.length === 0) return [];
  const whole = exact.length ? `(?!(?:${exact.map(escapeRegExp).join("|")})$)` : "";
  const part = quarantined.length ? `(?!.*(?:${quarantined.map(escapeRegExp).join("|")}))` : "";
  return ["-t", `^${whole}${part}.*$`];
}

export function absentSkips(baseDir, check) {
  const path = join(baseDir, check.dir, check.file);
  if (!(check.skip?.length && existsSync(path))) return [];
  const text = readFileSync(path, "utf8");
  return check.skip.filter((entry) => !text.includes(`it(${JSON.stringify(entry.name)}`));
}

export function checkGroups(baseDir, quarantine = [], headDir) {
  const groups = new Map();
  const missing = [];
  for (const check of WRITER_CHECKS) {
    if (!existsSync(join(baseDir, check.dir, check.file))) {
      const atHead = headDir === undefined || existsSync(join(headDir, check.dir, check.file));
      missing.push({ ...check, atHead });
      continue;
    }
    const group = groups.get(check.dir) ?? {
      dir: check.dir,
      files: [],
      skips: [],
      quarantined: [],
      absent: [],
    };
    group.files.push(check.file);
    group.skips.push(
      ...(check.skip ?? []).map((entry) => `${entry.suite ?? check.suite} > ${entry.name}`),
    );
    group.absent.push(
      ...absentSkips(baseDir, check).map((entry) => `${check.file}: ${entry.name}`),
    );
    const quarantined = quarantine.filter(
      (entry) =>
        entry.runner === "vitest" &&
        isIntegration(entry) &&
        entry.file === `${check.dir}/${check.file}`,
    );
    group.quarantined.push(...quarantined.map((entry) => entry.name));
    groups.set(check.dir, group);
  }
  return { groups: [...groups.values()], missing };
}

export function vitestArgs(group, jsonFile) {
  return [
    "node_modules/vitest/vitest.mjs",
    "run",
    ...group.files,
    `--test-timeout=${TEST_TIMEOUT}`,
    `--hook-timeout=${TEST_TIMEOUT}`,
    "--maxWorkers=2",
    "--reporter=default",
    "--reporter=json",
    `--outputFile.json=${jsonFile}`,
    ...skipPattern(group.skips, group.quarantined),
  ];
}

const COLOUR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

const firstLine = (text) =>
  (text ?? "")
    .replace(COLOUR, "")
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "")
    ?.slice(0, 240);

function countTest(counts, test) {
  if (test.status === "passed") {
    counts.passed += 1;
  } else if (test.status === "failed") {
    counts.failed += 1;
    const first = firstLine(test.failureMessages?.[0]);
    counts.failures.push(first ? `${test.fullName}: ${first}` : test.fullName);
  } else {
    counts.skipped += 1;
  }
}

export function summarize(json, dir) {
  const byFile = new Map();
  for (const result of json?.testResults ?? []) {
    const file = result.name.slice(result.name.indexOf(`${dir}/`) + dir.length + 1);
    const counts = { passed: 0, failed: 0, skipped: 0, failures: [] };
    for (const test of result.assertionResults ?? []) countTest(counts, test);
    if (result.status === "failed" && counts.failed === 0) {
      counts.failed += 1;
      counts.failures.push(`the file failed to run: ${(result.message ?? "").split("\n")[0]}`);
    }
    byFile.set(file, counts);
  }
  return byFile;
}

export function judgeGroup(group, status, byFile) {
  return group.files.map((file) => {
    const counts = byFile.get(file);
    if (!counts) return { file, ok: false, line: `${file}: no result (vitest exit ${status})` };
    const ok = counts.failed === 0 && counts.passed > 0;
    const line = `${file}: ${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped`;
    const failures = counts.failures.map((name) => `    failed: ${name}`);
    const empty = counts.passed === 0 && counts.failed === 0 ? ["    no test ran"] : [];
    return { file, ok, line: [line, ...failures, ...empty].join("\n") };
  });
}

function git(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

class Session {
  constructor(root, write) {
    this.root = root;
    this.write = write;
    this.cleanups = [];
    this.child = undefined;
    this.graceful = false;
    this.signal = undefined;
    this.hard = false;
  }

  log(line) {
    this.write(`smoke: ${line}\n`);
  }

  stop(signal) {
    const again = this.signal !== undefined;
    this.signal = signal;
    if (this.graceful && !again && this.child) {
      this.log(
        `${signal}: the running base tests finish and drop their own databases; send it again to stop them now`,
      );
      return;
    }
    this.hard = this.hard || (this.graceful && this.child !== undefined);
    this.kill(signal);
  }

  kill(signal) {
    const { child } = this;
    if (!child) return;
    try {
      if (this.graceful && child.pid) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch {
      child.kill(signal);
    }
  }

  checkStopped() {
    if (this.signal) throw new SmokeError(`stopped by ${this.signal}`);
  }

  run(command, args, { cwd, env, capture = false, graceful = false }) {
    this.checkStopped();
    return new Promise((done) => {
      const child = spawn(command, args, {
        cwd,
        env,
        detached: graceful,
        stdio: capture ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "inherit"],
      });
      this.child = child;
      this.graceful = graceful;
      let output = "";
      child.stdout?.on("data", (chunk) => {
        output += chunk;
      });
      child.stderr?.on("data", (chunk) => {
        output += chunk;
      });
      child.on("error", (error) => done({ status: 127, output: error.message }));
      child.on("exit", (code, signal) => {
        this.child = undefined;
        this.graceful = false;
        done({ status: code ?? (signal ? signalExit(signal) : 1), output });
      });
    });
  }

  async cleanup() {
    for (const step of this.cleanups.reverse()) {
      try {
        await step();
      } catch (error) {
        this.log(`cleanup: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}

async function adminClient(root, env) {
  const config = await import(pathToFileURL(join(root, "packages/db/src/config.ts")).href);
  const serverUrl = config.resolveDatabaseUrl(databaseEnv(root, env));
  if (!config.isLoopbackDatabaseUrl(serverUrl)) {
    throw new SmokeError("refusing a database server that is not on this machine");
  }
  const pg = createRequire(join(root, "packages/db/package.json"))("pg");
  const adminUrl = config.withDatabase(serverUrl, "postgres");
  const admin = new pg.Client({ connectionString: adminUrl, application_name: "gerlines-smoke" });
  await admin.connect();
  return { admin, serverUrl, withDatabase: config.withDatabase };
}

async function dropOwned(admin, prefix, name, force) {
  if (createdAt(prefix, name) === undefined) {
    throw new SmokeError(`refusing to drop ${name}: not a database of this smoke`);
  }
  await admin.query(
    `DROP DATABASE IF EXISTS ${admin.escapeIdentifier(name)}${force ? " WITH (FORCE)" : ""}`,
  );
}

async function openDatabase(session, prefix, env) {
  const { admin, serverUrl, withDatabase } = await adminClient(session.root, env);
  session.cleanups.push(() => admin.end());
  session.admin = admin;
  const { rows } = await admin.query(
    `SELECT d.datname AS name,
            (SELECT count(*) FROM pg_stat_activity a WHERE a.datname = d.datname)::int AS connections
       FROM pg_database d WHERE starts_with(d.datname, $1)`,
    [prefix],
  );
  for (const name of staleDatabases(prefix, rows, Date.now())) {
    await dropOwned(admin, prefix, name, false).then(
      () => session.log(`dropped ${name}, left behind by an earlier run`),
      () => undefined,
    );
  }
  const name = databaseName(prefix);
  await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(name)} TEMPLATE template0`);
  session.cleanups.push(async () => {
    await dropOwned(admin, prefix, name, true);
    session.log(`dropped ${name}`);
  });
  session.log(`created ${name}`);
  return { name, url: withDatabase(serverUrl, name) };
}

async function migrateWithHead(session, url, dir) {
  const runner = await import(pathToFileURL(join(session.root, "packages/db/src/runner.ts")).href);
  const started = performance.now();
  const applied = await runner.migrateUp({
    databaseUrl: url,
    migrationsDir: dir,
    lockWaitMs: 10_000,
  });
  const last = applied.at(-1);
  session.log(
    `HEAD's runner applied ${applied.length} migrations, the last ${last ? `${pad(last.version)} ${last.name}` : "none"}, in ${((performance.now() - started) / 1000).toFixed(1)} s`,
  );
}

function checkoutBase(session, args, env) {
  if (args.baseDir) {
    const dir = resolve(session.root, args.baseDir);
    if (!existsSync(join(dir, MIGRATIONS_DIR))) {
      throw new SmokeError(`${dir} holds no ${MIGRATIONS_DIR}`);
    }
    let sha = "";
    try {
      sha = git(dir, ["rev-parse", "HEAD"]);
    } catch {
      sha = "unknown";
    }
    return { dir, label: `${args.baseDir} (${sha.slice(0, 8)})` };
  }
  const base = resolveBase(session.root, args.base || env.CHECK_BASE || undefined);
  if (!base) throw new CheckUsageError("no main or origin/main to compare with; pass --base <ref>");
  const parent = mkdtempSync(join(tmpdir(), "gerlines-smoke-base-"));
  const dir = join(parent, "base");
  session.cleanups.push(() => rmSync(parent, { recursive: true, force: true }));
  git(session.root, ["worktree", "add", "--detach", "--quiet", dir, base.sha]);
  session.cleanups.push(() => {
    git(session.root, ["worktree", "remove", "--force", dir]);
    session.log(`removed the worktree ${dir}`);
  });
  session.log(`checked out ${base.ref} (${base.sha.slice(0, 8)}) into ${dir}`);
  return { dir, label: `${base.ref} (${base.sha.slice(0, 8)})` };
}

function cleanEnv(env, extra) {
  const result = { ...env };
  for (const key of DATABASE_KEYS) delete result[key];
  return { ...result, ...extra };
}

async function installBase(session, baseDir, groups, env) {
  const filters = groups.flatMap((group) => {
    const manifest = JSON.parse(readFileSync(join(baseDir, group.dir, "package.json"), "utf8"));
    return ["--filter", `${manifest.name}...`];
  });
  const args = ["install", "--frozen-lockfile", "--prefer-offline", "--ignore-scripts", ...filters];
  const started = performance.now();
  const result = await session.run("pnpm", args, {
    cwd: baseDir,
    env: cleanEnv(env),
    capture: true,
  });
  session.checkStopped();
  if (result.status !== 0) {
    throw new SmokeError(`pnpm ${args.join(" ")} failed in the base:\n${result.output.trim()}`);
  }
  session.log(
    `installed the base's dependencies in ${((performance.now() - started) / 1000).toFixed(1)} s`,
  );
}

async function askBaseRunner(session, baseDir, url, env) {
  const result = await session.run(process.execPath, ["src/cli.ts", "migrate"], {
    cwd: join(baseDir, "packages/db"),
    env: cleanEnv(env, { DATABASE_URL: url }),
    capture: true,
  });
  session.checkStopped();
  const verdict = runnerVerdict(result);
  session.log(`old runner: ${verdict.text}`);
  return verdict;
}

function overlayMigrations(baseDir, assembledDir) {
  const target = join(baseDir, MIGRATIONS_DIR);
  for (const name of migrationFiles(target)) unlinkSync(join(target, name));
  for (const name of migrationFiles(assembledDir)) {
    copyFileSync(join(assembledDir, name), join(target, name));
  }
}

async function runGroup(session, baseDir, group, url, env, tmp) {
  const jsonFile = join(tmp, `${group.dir.replaceAll("/", "-")}.json`);
  session.log(`base writer tests in ${group.dir}: ${group.files.join(", ")}`);
  const started = performance.now();
  const result = await session.run(process.execPath, vitestArgs(group, jsonFile), {
    cwd: join(baseDir, group.dir),
    env: cleanEnv(env, { DATABASE_URL: url, GERLINES_DB_TESTS: "required", FORCE_COLOR: "0" }),
    graceful: true,
  });
  session.checkStopped();
  const json = existsSync(jsonFile) ? JSON.parse(readFileSync(jsonFile, "utf8")) : undefined;
  const judged = judgeGroup(group, result.status, summarize(json, group.dir));
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  return { dir: group.dir, seconds, judged };
}

export function missingLines(missing) {
  return missing.map((check) =>
    check.atHead
      ? `NOT RUN ${check.dir}/${check.file}: a writer test here that the base does not have (new since the base, or renamed or moved there)`
      : `NOT RUN ${check.dir}/${check.file}: neither here nor at the base, so WRITER_CHECKS is out of date`,
  );
}

export function planLines(groups, missing) {
  const lines = [];
  for (const group of groups) {
    lines.push(`  ${group.dir}: ${group.files.join(", ")}`);
    for (const name of group.skips) lines.push(`    left out: ${name}`);
    for (const name of group.quarantined) lines.push(`    left out, quarantined: ${name}`);
    for (const name of group.absent) lines.push(`    skip names no test at the base: ${name}`);
  }
  return [...lines, ...missingLines(missing).map((line) => `  ${line}`)];
}

export async function smoke(argv, { root = repoRoot(), env = process.env, write } = {}) {
  const args = parseArgs(argv);
  const session = new Session(root, write);
  const onSignal = (signal) => session.stop(signal);
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  const started = performance.now();
  try {
    return await runSmoke(session, args, env, started);
  } catch (error) {
    if (error instanceof CheckUsageError) throw error;
    session.log(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
    return session.signal ? signalExit(session.signal) : 1;
  } finally {
    await session.cleanup();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

async function runSmoke(session, args, env, started) {
  const tmp = mkdtempSync(join(tmpdir(), "gerlines-smoke-"));
  session.cleanups.push(() => rmSync(tmp, { recursive: true, force: true }));
  const assembled = join(tmp, "migrations");
  const { names, seeded } = assembleMigrations(
    join(session.root, MIGRATIONS_DIR),
    args.seeds,
    assembled,
  );
  const base = checkoutBase(session, args, env);
  const { groups, missing } = checkGroups(base.dir, loadQuarantine(session.root), session.root);
  session.log(
    `base ${base.label}; HEAD ${names.length / 2} migrations${seeded.length ? `, seeded ${seeded.join(", ")}` : ""}`,
  );
  for (const line of planLines(groups, missing)) session.write(`${line}\n`);
  if (sameMigrations(join(base.dir, MIGRATIONS_DIR), assembled)) {
    session.log("the base holds the same migration files; nothing to check");
    return 0;
  }
  if (groups.length === 0) throw new SmokeError("none of the writer tests exists at the base");
  if (args.plan) return 0;
  const database = await openDatabase(session, args.prefix, env);
  await migrateWithHead(session, database.url, assembled);
  await installBase(session, base.dir, groups, env);
  const verdict = await askBaseRunner(session, base.dir, database.url, env);
  overlayMigrations(base.dir, assembled);
  const before = await testDatabases(session);
  const results = [];
  try {
    for (const group of groups) {
      results.push(await runGroup(session, base.dir, group, database.url, env, tmp));
    }
  } finally {
    if (session.hard) await reportLeftovers(session, before);
  }
  return report(session, { base, verdict, results, missing }, started);
}

export const TEST_DATABASE_PREFIX = "gerlines_test_";

async function testDatabases(session) {
  const { rows } = await session.admin.query(
    "SELECT datname AS name FROM pg_database WHERE starts_with(datname, $1)",
    [TEST_DATABASE_PREFIX],
  );
  return new Set(rows.map((row) => row.name));
}

async function reportLeftovers(session, before) {
  const left = [...(await testDatabases(session))].filter((name) => !before.has(name));
  if (left.length === 0) return;
  session.log(
    `the base tests were stopped before their own cleanup; databases that appeared meanwhile and may be theirs: ${left.join(", ")} (drop one with DROP DATABASE <name> WITH (FORCE) once nothing uses it)`,
  );
}

function report(session, { base, verdict, results, missing }, started) {
  const lines = [`\n== smoke of ${base.label} on HEAD's schema`];
  lines.push(`${verdict.ok ? "ok  " : "FAIL"} ${verdict.text}`);
  for (const result of results) {
    for (const judged of result.judged)
      lines.push(`${judged.ok ? "ok  " : "FAIL"} ${result.dir}/${judged.line}`);
    lines.push(`     ${result.dir} took ${result.seconds} s`);
  }
  lines.push(...missingLines(missing));
  const ok = verdict.ok && results.every((result) => result.judged.every((judged) => judged.ok));
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  lines.push(`smoke ${ok ? "passed" : "FAILED"} in ${seconds} s`);
  session.write(`${lines.join("\n")}\n`);
  return ok ? 0 : 1;
}

async function main(argv) {
  const write = (text) => process.stdout.write(text);
  try {
    return await smoke(argv, { write });
  } catch (error) {
    if (!(error instanceof CheckUsageError)) throw error;
    write(`smoke: ${error.message}\n`);
    return 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
