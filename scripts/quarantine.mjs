#!/usr/bin/env node
// The test quarantine: tests that fail only under load, each with a reason, an owner, the task that fixes it and an
// expiry at most 14 days after it was added. `pnpm check:quick`, `check:full` and `check:e2e` leave these tests out
// (vitest `-t`, pytest `--deselect`, Playwright `--grep-invert`, node `--test-skip-pattern`); `run` runs only them,
// repeatedly, so a fix can be shown. `check` fails on an expired or malformed entry, on more than five entries, and
// on an entry whose test no longer exists. `name` is the test's name as the runner shows it, or the name of its
// describe block when the tests of the block depend on each other (leaving one out would break the next). `report`
// runs the named files' quarantined tests once and always exits 0; the check commands end with it, so a quarantined
// test is still run and seen. Integration tests run inside a throwaway database (the caller's, or one of their own).
// Usage: node scripts/quarantine.mjs check | list | run [--repeat <n>] | report [file...]
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DATABASE_KEYS, databaseEnv, isThrowawayName, openThrowaway } from "./throwaway-db.mjs";

export const QUARANTINE_FILE = "scripts/test-quarantine.json";
export const MAX_ENTRIES = 5;
export const MAX_DAYS = 14;
export const RUNNERS = ["vitest", "pytest", "playwright", "node"];
const FIELDS = ["runner", "file", "name", "reason", "owner", "added", "expires", "task"];
const DAY_MS = 86_400_000;

export function loadQuarantine(root) {
  const data = JSON.parse(readFileSync(join(root, QUARANTINE_FILE), "utf8"));
  if (!Array.isArray(data.tests)) throw new Error(`${QUARANTINE_FILE} has no tests array`);
  return data.tests;
}

export function today() {
  return new Date().toISOString().slice(0, 10);
}

function parseDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return undefined;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value
    ? undefined
    : time;
}

function pytestFunction(name) {
  return name.split("::").at(-1)?.replace(/\[.*$/, "") ?? "";
}

export function testIsDeclared(entry, text) {
  if (entry.runner === "pytest") {
    const parts = entry.name.split("::");
    const classes = parts
      .slice(0, -1)
      .every((name) => new RegExp(`^class ${name}\\b`, "m").test(text));
    return classes && new RegExp(`\\bdef ${pytestFunction(entry.name)}\\(`).test(text);
  }
  const call = String.raw`\b(?:describe|it|test)(?:\.[A-Za-z]+(?:\([^()]*\))?)*\(\s*["'\x60]`;
  return new RegExp(`${call}${escapeRegExp(entry.name)}`).test(text);
}

function fieldProblems(entry, label) {
  const problems = [];
  for (const field of FIELDS) {
    if (typeof entry[field] !== "string" || entry[field].trim() === "") {
      problems.push(`${label}: ${field} is missing`);
    }
  }
  if (entry.runner && !RUNNERS.includes(entry.runner)) {
    problems.push(`${label}: runner ${entry.runner} is not one of ${RUNNERS.join(", ")}`);
  }
  if (entry.task && !/^(?=.*\d)#?[A-Za-z0-9-]{1,20}$/.test(entry.task)) {
    problems.push(`${label}: task ${entry.task} is not an id like #123`);
  }
  if (typeof entry.name === "string" && entry.name.length < 8) {
    problems.push(`${label}: name is too short to name one test`);
  }
  return problems;
}

function dateProblems(entry, label, now) {
  const added = parseDay(entry.added);
  const expires = parseDay(entry.expires);
  const current = parseDay(now);
  if (added === undefined) return [`${label}: added ${entry.added} is not a date YYYY-MM-DD`];
  if (expires === undefined) return [`${label}: expires ${entry.expires} is not a date YYYY-MM-DD`];
  const problems = [];
  if (expires < added) problems.push(`${label}: expires before it was added`);
  if (expires - added > MAX_DAYS * DAY_MS) {
    problems.push(`${label}: expires more than ${MAX_DAYS} days after it was added`);
  }
  if (current !== undefined && current > expires) {
    problems.push(`${label}: expired on ${entry.expires}; fix the test or remove the entry`);
  }
  if (current !== undefined && added > current) problems.push(`${label}: added in the future`);
  return problems;
}

function existenceProblems(entry, label, readTracked) {
  if (typeof entry.file !== "string" || typeof entry.name !== "string") return [];
  const text = readTracked(entry.file);
  if (text === undefined) return [`${label}: ${entry.file} is not a tracked file`];
  return testIsDeclared(entry, text) ? [] : [`${label}: no test ${entry.name} in ${entry.file}`];
}

export function quarantineProblems(entries, { now = today(), readTracked }) {
  const problems = [];
  if (entries.length > MAX_ENTRIES) {
    problems.push(`${entries.length} entries; at most ${MAX_ENTRIES} tests may be quarantined`);
  }
  const seen = new Set();
  for (const [index, entry] of entries.entries()) {
    const label = `entry ${index + 1} (${entry.file ?? "?"})`;
    problems.push(...fieldProblems(entry, label));
    problems.push(...dateProblems(entry, label, now));
    problems.push(...existenceProblems(entry, label, readTracked));
    const key = `${entry.runner}\0${entry.file}\0${entry.name}`;
    if (seen.has(key)) problems.push(`${label}: listed twice`);
    seen.add(key);
  }
  return problems;
}

export function trackedReader(root) {
  const tracked = new Set(
    execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0"),
  );
  return (file) =>
    tracked.has(file) && existsSync(join(root, file))
      ? readFileSync(join(root, file), "utf8")
      : undefined;
}

export const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function namePattern(entries) {
  return entries.map((entry) => escapeRegExp(entry.name)).join("|");
}

export function vitestSkipArgs(entries) {
  return entries.length === 0 ? [] : ["-t", `^(?!.*(?:${namePattern(entries)})).*$`];
}

export function pytestDeselectArgs(entries) {
  return entries.flatMap((entry) => ["--deselect", `${entry.file}::${entry.name}`]);
}

export function playwrightSkipArgs(entries) {
  return entries.length === 0 ? [] : ["--grep-invert", namePattern(entries)];
}

export function nodeSkipArgs(entries) {
  return entries.flatMap((entry) => ["--test-skip-pattern", escapeRegExp(entry.name)]);
}

export function isIntegration(entry) {
  return /\.integration\.test\.[a-z]+$/.test(entry.file);
}

export function packageOf(root, file) {
  let dir = dirname(file);
  while (dir !== "." && dir !== "/") {
    const manifest = join(root, dir, "package.json");
    if (existsSync(manifest)) {
      return { dir, name: JSON.parse(readFileSync(manifest, "utf8")).name };
    }
    dir = dirname(dir);
  }
  return undefined;
}

export function runCommand(root, entry) {
  if (entry.runner === "pytest") {
    return ["uv", "run", "--frozen", "pytest", `${entry.file}::${entry.name}`];
  }
  if (entry.runner === "node") {
    return ["node", "--test", "--test-name-pattern", escapeRegExp(entry.name), entry.file];
  }
  const pkg = packageOf(root, entry.file);
  if (!pkg) throw new Error(`${entry.file} is in no workspace package`);
  const file = entry.file.slice(pkg.dir.length + 1);
  const name = escapeRegExp(entry.name);
  if (entry.runner === "playwright") {
    return ["pnpm", "--filter", pkg.name, "exec", "playwright", "test", file, "--grep", name];
  }
  const integration = isIntegration(entry) ? ["--test-timeout=60000", "--hook-timeout=60000"] : [];
  return ["pnpm", "--filter", pkg.name, "exec", "vitest", "run", file, ...integration, "-t", name];
}

function runOnce(root, entry, env) {
  const argv = runCommand(root, entry);
  const started = Date.now();
  const result = spawnSync(argv[0] ?? "", argv.slice(1), {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...env, NO_COLOR: "1" },
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  return {
    passed: result.status === 0,
    seconds: (Date.now() - started) / 1000,
    error: output.match(/\w*Error: [^\n]*/)?.[0] ?? `exit ${result.status}`,
  };
}

function testEnv(entry, env, database) {
  const clean = Object.fromEntries(
    Object.entries(env).filter(([key]) => !DATABASE_KEYS.includes(key)),
  );
  if (!isIntegration(entry)) return clean;
  return {
    ...clean,
    ...database,
    GERLINES_DB_TESTS: env.GERLINES_DB_TESTS ?? "required",
  };
}

async function ownDatabase(root, entries, env) {
  if (!entries.some(isIntegration)) return { env: {}, close: async () => undefined };
  if (isThrowawayName(env.POSTGRES_DB)) {
    return { env: databaseEnv(root, env), close: async () => undefined };
  }
  const log = (line) => process.stdout.write(`quarantine: ${line}\n`);
  const database = await openThrowaway(root, env, { log });
  const server = databaseEnv(root, env);
  return {
    env: { ...server, POSTGRES_DB: database.name, DATABASE_URL: database.url },
    close: database.close,
  };
}

export async function runQuarantined(
  root,
  entries,
  { repeat = 1, env = process.env, once = runOnce } = {},
) {
  const load = () => `${loadavg()[0].toFixed(1)} on ${cpus().length} cores`;
  const database = await ownDatabase(root, entries, env);
  let failed = 0;
  try {
    for (const entry of entries) {
      let passed = 0;
      for (let round = 1; round <= repeat; round += 1) {
        const result = once(root, entry, testEnv(entry, env, database.env));
        if (result.passed) passed += 1;
        process.stdout.write(
          `quarantined ${entry.name} (${entry.file}, expires on ${entry.expires}): run ${round} ${result.passed ? "passed" : `FAILED (${result.error})`} in ${result.seconds.toFixed(1)} s, load ${load()}\n`,
        );
      }
      failed += repeat - passed;
      process.stdout.write(`${passed} of ${repeat} passed\n`);
    }
  } finally {
    await database.close();
  }
  return { failed };
}

export function selectEntries(entries, files) {
  return files.length === 0 ? entries : entries.filter((entry) => files.includes(entry.file));
}

async function main(args) {
  const root = resolve(join(dirname(fileURLToPath(import.meta.url)), ".."));
  const entries = loadQuarantine(root);
  const command = args[0] ?? "check";
  if (command === "list") {
    for (const entry of entries) {
      process.stdout.write(
        `${entry.runner}\t${entry.file}\t${entry.name}\texpires ${entry.expires}\t${entry.task}\n`,
      );
    }
    return 0;
  }
  const problems = quarantineProblems(entries, { readTracked: trackedReader(root) });
  if (problems.length > 0) {
    process.stderr.write(`${QUARANTINE_FILE}:\n${problems.join("\n")}\n`);
    return 1;
  }
  if (command === "check") {
    process.stdout.write(
      `test quarantine: ${entries.length} of at most ${MAX_ENTRIES} entries, none expired, every test exists\n`,
    );
    return 0;
  }
  if (command === "run") {
    const repeatIndex = args.indexOf("--repeat");
    const repeat = repeatIndex >= 0 ? Number(args[repeatIndex + 1]) : 5;
    const { failed } = await runQuarantined(root, entries, { repeat });
    return failed === 0 ? 0 : 1;
  }
  if (command === "report") {
    const selected = selectEntries(entries, args.slice(1));
    const { failed } = await runQuarantined(root, selected, { repeat: 1 });
    process.stdout.write(
      `quarantine report: ${selected.length - failed} of ${selected.length} passed; a quarantined test never fails the check\n`,
    );
    return 0;
  }
  process.stderr.write(
    "usage: node scripts/quarantine.mjs check | list | run [--repeat <n>] | report [file...]\n",
  );
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
