import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { CheckUsageError } from "./check.mjs";
import { listSteps, readStep, readWorkflow, runStep } from "./ci-workflow.mjs";
import {
  absentSkips,
  assembleMigrations,
  checkGroups,
  createdAt,
  DEFAULT_PREFIX,
  databaseName,
  judgeGroup,
  missingLines,
  parseArgs,
  planLines,
  runnerVerdict,
  SCHEMA_SUITE,
  SCHEMA_TEST_SKIPS,
  SIGNALS_SUITE,
  SIGNALS_TEST_SKIPS,
  sameMigrations,
  skipPattern,
  smoke,
  staleDatabases,
  summarize,
  vitestArgs,
  WRITER_CHECKS,
} from "./smoke-previous-schema.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const temps = [];

after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function temp() {
  const dir = mkdtempSync(join(tmpdir(), "gerlines-smoke-test-"));
  temps.push(dir);
  return dir;
}

function writeFiles(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

describe("options", () => {
  it("defaults to the smoke prefix and collects seeds in order", () => {
    assert.deepEqual(parseArgs(["--seed", "a.sql", "--base", "main", "--seed", "b.sql"]), {
      seeds: ["a.sql", "b.sql"],
      prefix: DEFAULT_PREFIX,
      plan: false,
      base: "main",
    });
    assert.equal(parseArgs(["--plan", "--db-prefix", "gerlines_trial_"]).prefix, "gerlines_trial_");
  });

  for (const [what, argv] of [
    ["both bases", ["--base", "main", "--base-dir", "x"]],
    ["a prefix that is not gerlines_<word>_", ["--db-prefix", "gerlines_"]],
    ["the shared database as a prefix", ["--db-prefix", "gerlines"]],
    ["an unknown option", ["--keep"]],
    ["a missing value", ["--seed"]],
  ]) {
    it(`refuses ${what}`, () => {
      assert.throws(() => parseArgs(argv), CheckUsageError);
    });
  }
});

describe("throwaway database names", () => {
  it("carry the prefix and the UTC creation time, and only its own names are dated", () => {
    const now = Date.UTC(2026, 10, 13, 1, 2, 3);
    const name = databaseName("gerlines_trial_", now, "0123abcd");
    assert.equal(name, "gerlines_trial_20261113t010203_0123abcd");
    assert.equal(createdAt("gerlines_trial_", name), now);
    for (const other of ["gerlines", "gerlines_other", "gerlines_check_20261113t010203_0123abcd"]) {
      assert.equal(createdAt("gerlines_trial_", other), undefined);
    }
  });

  it("drops only old databases of its prefix that nobody is connected to", () => {
    const now = Date.UTC(2026, 10, 13, 12);
    const old = databaseName(DEFAULT_PREFIX, now - 7 * 3_600_000, "aaaaaaaa");
    const busy = databaseName(DEFAULT_PREFIX, now - 7 * 3_600_000, "bbbbbbbb");
    const fresh = databaseName(DEFAULT_PREFIX, now - 3_600_000, "cccccccc");
    const rows = [
      { name: old, connections: 0 },
      { name: busy, connections: 1 },
      { name: fresh, connections: 0 },
      { name: "gerlines", connections: 0 },
      { name: `${DEFAULT_PREFIX}keep`, connections: 0 },
    ];
    assert.deepEqual(staleDatabases(DEFAULT_PREFIX, rows, now), [old]);
  });
});

describe("the migrations the base meets", () => {
  it("are HEAD's files with the seeds numbered after the newest, each with a down file", () => {
    const head = temp();
    writeFiles(head, {
      "0001_a.up.sql": "SELECT 1;",
      "0001_a.down.sql": "SELECT 1;",
      "0007_b.up.sql": "SELECT 2;",
      "0007_b.down.sql": "SELECT 2;",
      "notes.txt": "not copied",
    });
    const seed = join(temp(), "drop.sql");
    writeFileSync(seed, "ALTER TABLE t DROP COLUMN c;\n");
    const out = join(temp(), "assembled");
    const { names, seeded } = assembleMigrations(head, [seed, seed], out);
    assert.deepEqual(seeded, ["0008_smoke_seed_1", "0009_smoke_seed_2"]);
    assert.equal(names.length, 8);
    assert.equal(
      readFileSync(join(out, "0008_smoke_seed_1.up.sql"), "utf8"),
      "ALTER TABLE t DROP COLUMN c;\n",
    );
    assert.ok(existsSync(join(out, "0009_smoke_seed_2.down.sql")));
    assert.ok(!existsSync(join(out, "notes.txt")));
    assert.equal(sameMigrations(head, out), false);
    const plain = join(temp(), "plain");
    assembleMigrations(head, [], plain);
    assert.equal(sameMigrations(head, plain), true);
  });

  it("differ from the base when one byte differs", () => {
    const a = temp();
    const b = temp();
    writeFiles(a, { "0001_a.up.sql": "SELECT 1;\n", "0001_a.down.sql": "SELECT 1;\n" });
    writeFiles(b, { "0001_a.up.sql": "SELECT 1;\n", "0001_a.down.sql": "SELECT 1; \n" });
    assert.equal(sameMigrations(a, b), false);
  });
});

describe("the base runner's answer", () => {
  it("passes nothing to apply and a refusal of unknown migrations", () => {
    assert.equal(runnerVerdict({ status: 0, output: "database x\nnothing to apply\n" }).ok, true);
    const refused = runnerVerdict({
      status: 1,
      output: "database x\napplied migration 102 place_alias has no file\n",
    });
    assert.equal(refused.ok, true);
    assert.match(refused.text, /refuses and applies nothing \(applied migration 102 place_alias/);
  });

  it("fails when it applies migrations of its own or ends with another error", () => {
    assert.equal(runnerVerdict({ status: 0, output: "applied 0100 notices (12 ms)\n" }).ok, false);
    const other = runnerVerdict({
      status: 1,
      output: "migration 99 x changed after it was applied\n",
    });
    assert.equal(other.ok, false);
    assert.match(other.text, /exit 1: migration 99 x changed/);
  });
});

describe("the writer tests of the base", () => {
  it("are files of this repository, and every name left out names a test of the schema file", () => {
    for (const check of WRITER_CHECKS) {
      assert.ok(existsSync(join(root, check.dir, check.file)), `${check.dir}/${check.file}`);
    }
    const schema = readFileSync(join(root, "packages/db/src/schema.integration.test.ts"), "utf8");
    assert.ok(schema.includes(`const suiteName = reachable\n  ? ${JSON.stringify(SCHEMA_SUITE)}`));
    for (const skip of SCHEMA_TEST_SKIPS) {
      assert.ok(schema.includes(`it(${JSON.stringify(skip.name)}`), skip.name);
      assert.ok(skip.why.length > 10);
    }
    assert.deepEqual(absentSkips(root, WRITER_CHECKS[0]), []);
    const signals = WRITER_CHECKS.find(
      (check) => check.file === "src/signals/signals.integration.test.ts",
    );
    const text = readFileSync(join(root, signals.dir, signals.file), "utf8");
    assert.ok(text.includes(`describe.skipIf(!available)(${JSON.stringify(SIGNALS_SUITE)}`));
    for (const skip of SIGNALS_TEST_SKIPS) {
      assert.ok(text.includes(`it(${JSON.stringify(skip.name)}`), skip.name);
      assert.ok(skip.why.length > 10);
      if (skip.suite !== undefined) {
        assert.ok(text.includes(`${JSON.stringify(skip.suite)},\n  () => {`), skip.suite);
      }
    }
    assert.deepEqual(absentSkips(root, signals), []);
  });

  it("leave a test of another suite of the same file out by that suite's name", () => {
    const base = temp();
    writeFiles(base, { "services/ingest/src/signals/signals.integration.test.ts": "" });
    const { groups } = checkGroups(base, []);
    const nested = SIGNALS_TEST_SKIPS.filter((skip) => skip.suite !== undefined);
    assert.equal(nested.length, 2);
    for (const skip of SIGNALS_TEST_SKIPS) {
      assert.ok(groups[0].skips.includes(`${skip.suite ?? SIGNALS_SUITE} > ${skip.name}`));
    }
    const [, pattern] = skipPattern(groups[0].skips, []);
    const matches = (name) => new RegExp(pattern).test(name);
    assert.equal(matches(`${nested[0].suite} > ${nested[0].name}`), false);
    assert.equal(matches(`${SIGNALS_SUITE} > ${nested[0].name}`), true);
    assert.equal(
      matches(`${SIGNALS_SUITE} > parses a recorded day twice into identical rows`),
      true,
    );
  });

  it("name a skipped title the base does not have", () => {
    const base = temp();
    writeFiles(base, {
      "packages/db/src/schema.integration.test.ts":
        'it("rolls back one step at a time", () => {});',
    });
    const absent = absentSkips(base, WRITER_CHECKS[0]);
    assert.equal(absent.length, SCHEMA_TEST_SKIPS.length - 1);
    const { groups } = checkGroups(base, []);
    assert.match(
      planLines(groups, []).join("\n"),
      /skip names no test at the base: src\/schema\.integration\.test\.ts: creates exactly the expected indexes/,
    );
  });

  it("run the files the base has, name the writer tests it lacks, and leave out the skipped and quarantined names", () => {
    const base = temp();
    writeFiles(base, {
      "packages/db/src/schema.integration.test.ts": "",
      "services/ingest/src/reindex.integration.test.ts": "",
    });
    const quarantine = [
      {
        runner: "vitest",
        file: "services/ingest/src/reindex.integration.test.ts",
        name: "replaces only the gaps",
      },
      { runner: "vitest", file: "services/ingest/src/other.test.ts", name: "unrelated" },
    ];
    const { groups, missing } = checkGroups(base, quarantine, root);
    assert.deepEqual(
      groups.map((group) => [group.dir, group.files]),
      [
        ["packages/db", ["src/schema.integration.test.ts"]],
        ["services/ingest", ["src/reindex.integration.test.ts"]],
      ],
    );
    assert.equal(groups[0].skips.length, SCHEMA_TEST_SKIPS.length);
    assert.equal(groups[0].skips[0], `${SCHEMA_SUITE} > ${SCHEMA_TEST_SKIPS[0].name}`);
    assert.deepEqual(groups[1].quarantined, ["replaces only the gaps"]);
    assert.equal(missing.length, WRITER_CHECKS.length - 2);
    const lines = missingLines(missing);
    assert.ok(
      lines.every((line) =>
        /^NOT RUN services\/ingest\/.* a writer test here that the base does not have/.test(line),
      ),
    );
  });

  it("leave out exactly the skipped full names, and quarantined names wherever they appear", () => {
    const [, pattern] = skipPattern(["suite > rolls back", "suite > a.b (c)"], ["flaky (x)"]);
    const keeps = (name) => new RegExp(pattern).test(name);
    assert.equal(keeps("suite > rolls back"), false);
    assert.equal(keeps("suite > rolls back one step at a time"), true);
    assert.equal(keeps("suite > foo rolls back"), true);
    assert.equal(keeps("other suite > rolls back"), true);
    assert.equal(keeps("suite > a.b (c)"), false);
    assert.equal(keeps("suite > aXb (c)"), true);
    assert.equal(keeps("block > is flaky (x) sometimes"), false);
    assert.deepEqual(skipPattern([], []), []);
  });

  it("run vitest with long timeouts, two workers, a JSON report and the skip pattern", () => {
    const args = vitestArgs(
      { files: ["src/a.test.ts"], skips: ["x"], quarantined: [] },
      "/tmp/out.json",
    );
    assert.deepEqual(args.slice(0, 3), ["node_modules/vitest/vitest.mjs", "run", "src/a.test.ts"]);
    for (const expected of [
      "--test-timeout=120000",
      "--hook-timeout=120000",
      "--maxWorkers=2",
      "--reporter=json",
      "--outputFile.json=/tmp/out.json",
      "-t",
    ]) {
      assert.ok(args.includes(expected), expected);
    }
  });
});

describe("the result of a group", () => {
  const json = {
    testResults: [
      {
        name: "/tmp/x/base/services/ingest/src/a.integration.test.ts",
        status: "failed",
        assertionResults: [
          { status: "passed", fullName: "a > one" },
          {
            status: "failed",
            fullName: "a > two",
            failureMessages: [
              `\n${String.fromCharCode(27)}[31merror: column "http_status" of relation "raw_object" does not exist${String.fromCharCode(27)}[39m\n    at x`,
            ],
          },
          { status: "skipped", fullName: "a > three" },
        ],
      },
      {
        name: "/tmp/x/base/services/ingest/src/b.integration.test.ts",
        status: "failed",
        message: "Error: database is not reachable\n    at x",
        assertionResults: [],
      },
      {
        name: "/tmp/x/base/services/ingest/src/c.integration.test.ts",
        status: "passed",
        assertionResults: [{ status: "passed", fullName: "c > one" }],
      },
      {
        name: "/tmp/x/base/services/ingest/src/d.integration.test.ts",
        status: "passed",
        assertionResults: [{ status: "skipped", fullName: "d > one" }],
      },
    ],
  };

  it("passes a file only when a test passed and none failed", () => {
    const group = {
      files: [
        "src/a.integration.test.ts",
        "src/b.integration.test.ts",
        "src/c.integration.test.ts",
        "src/d.integration.test.ts",
        "src/e.integration.test.ts",
      ],
    };
    const judged = judgeGroup(group, 1, summarize(json, "services/ingest"));
    assert.deepEqual(
      judged.map((entry) => entry.ok),
      [false, false, true, false, false],
    );
    assert.match(
      judged[0].line,
      /1 passed, 1 failed, 1 skipped\n {4}failed: a > two: error: column "http_status" of relation "raw_object" does not exist$/,
    );
    assert.match(
      judged[1].line,
      /failed: the file failed to run: Error: database is not reachable$/,
    );
    assert.match(judged[3].line, /no test ran/);
    assert.match(judged[4].line, /no result \(vitest exit 1\)/);
  });
});

const expression = (body) => ["$", "{{ ", body, " }}"].join("");

describe("the CI wiring", () => {
  const workflow = readWorkflow(root);
  const step = readStep(workflow, "changes", { id: "migrations" });
  const decide = (mode, files) => {
    const list = join(temp(), "changed-files");
    writeFileSync(list, files.map((file) => `${file}\0`).join(""));
    const result = runStep(step, { env: { MODE: mode, CHANGED_FILES: list } });
    assert.equal(result.status, 0, result.stderr);
    return result.outputs.migrations;
  };

  it("marks a migration change only in diff mode and only under packages/db/migrations", () => {
    assert.equal(decide("diff", ["docs/a b.md", "packages/db/migrations/0102_x.up.sql"]), "true");
    assert.equal(
      decide("diff", ["packages/db/src/runner.ts", "packages/db/migrations.md"]),
      "false",
    );
    assert.equal(decide("diff", []), "false");
    assert.equal(decide("all", ["packages/db/migrations/0102_x.up.sql"]), "false");
  });

  it("gates the base checkout and the smoke on that mark, and runs the lint in the policy job", () => {
    const db = listSteps(workflow, "db");
    const gated = db.filter(
      (entry) => entry.if === expression("needs.changes.outputs.migrations == 'true'"),
    );
    assert.deepEqual(
      gated.map((entry) => entry.uses ?? entry.run?.trim()),
      [
        "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
        'mv .ci-base "$RUNNER_TEMP/ci-base"\nnode scripts/smoke-previous-schema.mjs --base-dir "$RUNNER_TEMP/ci-base"',
      ],
    );
    const lint = listSteps(workflow, "policy").find((entry) =>
      /lint-migrations/.test(entry.run ?? ""),
    );
    assert.equal(lint?.run?.trim(), "node scripts/lint-migrations.mjs --ci");
    assert.equal(lint?.env.MIGRATION_GREEN_BASE, expression("needs.changes.outputs.base"));
    assert.equal(
      lint?.env.MIGRATION_PUSH_BEFORE,
      expression("github.event_name == 'push' && github.event.before || ''"),
    );
  });
});

describe("the command", () => {
  const run = async (argv) => {
    let text = "";
    const status = await smoke(argv, {
      root,
      env: {},
      write: (chunk) => {
        text += chunk;
      },
    });
    return { status, text };
  };

  it("does nothing when the base holds the same migrations", async () => {
    const { status, text } = await run(["--base-dir", "."]);
    assert.equal(status, 0);
    assert.match(text, /the base holds the same migration files; nothing to check/);
  });

  it("plans a seeded run without a database", async () => {
    const seed = join(temp(), "seed.sql");
    writeFileSync(seed, "SELECT 1;\n");
    const { status, text } = await run(["--base-dir", ".", "--seed", seed, "--plan"]);
    assert.equal(status, 0);
    assert.match(text, /seeded \d{4}_smoke_seed_1/);
    assert.match(
      text,
      /left out: schema migrations against a throwaway database > rolls back one step at a time/,
    );
    assert.doesNotMatch(text, /created gerlines_/);
  });
});
