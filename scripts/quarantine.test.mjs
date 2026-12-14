import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  loadQuarantine,
  MAX_DAYS,
  MAX_ENTRIES,
  nodeSkipArgs,
  playwrightSkipArgs,
  pytestDeselectArgs,
  quarantineProblems,
  runCommand,
  runQuarantined,
  selectEntries,
  testIsDeclared,
  trackedReader,
  vitestSkipArgs,
} from "./quarantine.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const files = {
  "packages/p/src/a.test.ts": `it("waits for the slow server to answer twice", async () => {});\nit("stays", () => {});`,
  "pipelines/q/tests/test_b.py": "def test_waits_for_the_queue():\n    pass\n",
};
const readTracked = (file) => files[file];

const entry = (overrides = {}) => ({
  runner: "vitest",
  file: "packages/p/src/a.test.ts",
  name: "waits for the slow server to answer twice",
  reason: "a real one-second timer under load",
  owner: "maintainer",
  added: "2026-11-12",
  expires: "2026-11-26",
  task: "#75",
  ...overrides,
});

const problemsOf = (entries, now = "2026-11-20") =>
  quarantineProblems(entries, { now, readTracked });

describe("the quarantine file of this repository", () => {
  it("has no expired or malformed entry and names only tests that exist", () => {
    const entries = loadQuarantine(root);
    assert.deepEqual(quarantineProblems(entries, { readTracked: trackedReader(root) }), []);
  });
});

describe("quarantineProblems", () => {
  it("accepts a complete entry within its dates", () => {
    assert.deepEqual(problemsOf([entry()]), []);
    assert.deepEqual(problemsOf([entry()], "2026-11-26"), []);
  });

  it("fails on an entry past its expiry", () => {
    assert.match(problemsOf([entry()], "2026-11-27").join("\n"), /expired on 2026-11-26/);
  });

  it("fails on an entry whose test no longer exists", () => {
    assert.match(
      problemsOf([entry({ name: "a test that was renamed long ago" })]).join("\n"),
      /no test a test that was renamed long ago in packages\/p\/src\/a\.test\.ts/,
    );
    assert.match(
      problemsOf([entry({ file: "packages/p/src/gone.test.ts" })]).join("\n"),
      /gone\.test\.ts is not a tracked file/,
    );
  });

  it(`fails on more than ${MAX_ENTRIES} entries and on a quarantine longer than ${MAX_DAYS} days`, () => {
    const many = Array.from({ length: MAX_ENTRIES + 1 }, (_, index) =>
      entry({ name: `waits for the slow server to answer twice`, reason: `r${index}` }),
    );
    assert.match(problemsOf(many).join("\n"), /at most 5 tests may be quarantined/);
    assert.match(
      problemsOf([entry({ expires: "2026-11-27" })]).join("\n"),
      /expires more than 14 days after it was added/,
    );
  });

  it("fails on a missing owner, a task that is not an id, a bad date or an unknown runner", () => {
    const found = problemsOf([
      entry({ owner: "" }),
      entry({ task: "soon", name: "stays" }),
      entry({ added: "2026-02-30" }),
      entry({ runner: "jest" }),
    ]).join("\n");
    assert.match(found, /owner is missing/);
    assert.match(found, /task soon is not an id like #123/);
    assert.match(found, /name is too short/);
    assert.match(found, /added 2026-02-30 is not a date/);
    assert.match(found, /runner jest is not one of/);
  });

  it("finds a pytest test by its function", () => {
    const python = { runner: "pytest", file: "pipelines/q/tests/test_b.py" };
    assert.equal(
      testIsDeclared({ ...python, name: "test_waits_for_the_queue" }, files[python.file]),
      true,
    );
    assert.equal(testIsDeclared({ ...python, name: "test_gone[a]" }, files[python.file]), false);
    const inClass = "class TestQueue:\n    def test_waits(self):\n        pass\n";
    assert.equal(testIsDeclared({ ...python, name: "TestQueue::test_waits" }, inClass), true);
    assert.equal(testIsDeclared({ ...python, name: "TestGone::test_waits" }, inClass), false);
  });

  it("finds a test only where a describe, it or test call names it", () => {
    const vitest = { runner: "vitest", file: "a.test.ts" };
    const declared = (name, text) => testIsDeclared({ ...vitest, name }, text);
    assert.equal(
      declared("waits for the server", '// waits for the server\nit("other", f);'),
      false,
    );
    assert.equal(declared("waits for the server", 'const note = "waits for the server";'), false);
    assert.equal(declared("waits for the server", 'it("waits for the server", f);'), true);
    assert.equal(declared("waits for the server", "test(\n  'waits for the server',\n  f);"), true);
    assert.equal(declared("a block of tests", 'describe("a block of tests", () => {});'), true);
    assert.equal(declared("a skipped one", 'it.skipIf(!ok)("a skipped one", f);'), true);
    const template = ["it(`never backwards |dv/dt| within $", "{limit}`, f);"].join("");
    assert.equal(declared("never backwards |dv/dt|", template), true);
  });
});

describe("running quarantined tests", () => {
  it("counts a failed run without throwing and gives a unit test no database", async () => {
    const seen = [];
    const once = (_root, test, env) => {
      seen.push(env);
      return { passed: false, seconds: 0.2, error: `Error: ${test.name}` };
    };
    const env = { PATH: process.env.PATH, POSTGRES_DB: "gerlines", DATABASE_URL: "x" };
    const result = await runQuarantined(root, [entry()], { repeat: 2, env, once });
    assert.deepEqual(result, { failed: 2 });
    assert.equal(seen.length, 2);
    for (const passed of seen) {
      assert.equal(passed.POSTGRES_DB, undefined);
      assert.equal(passed.DATABASE_URL, undefined);
    }
  });

  it("reports only the entries of the named files", () => {
    const other = entry({ file: "packages/q/src/b.test.ts" });
    assert.deepEqual(selectEntries([entry(), other], ["packages/q/src/b.test.ts"]), [other]);
    assert.deepEqual(selectEntries([entry(), other], []), [entry(), other]);
  });
});

describe("runner arguments", () => {
  const quarantined = entry({ name: "waits |dv/dt| (twice)" });
  const fullName = (name) => `runRecorder against a local server ${name}`;

  it("vitest -t leaves out exactly the quarantined test", () => {
    const [flag, pattern] = vitestSkipArgs([quarantined]);
    assert.equal(flag, "-t");
    const matches = new RegExp(pattern ?? "");
    assert.equal(matches.test(fullName("waits |dv/dt| (twice)")), false);
    assert.equal(matches.test(fullName("waits dv/dt twice")), true);
    assert.equal(matches.test(fullName("stays")), true);
    assert.deepEqual(vitestSkipArgs([]), []);
  });

  it("pytest deselects by node id, Playwright and node skip by name", () => {
    assert.deepEqual(
      pytestDeselectArgs([
        { file: "pipelines/q/tests/test_b.py", name: "test_waits_for_the_queue" },
      ]),
      ["--deselect", "pipelines/q/tests/test_b.py::test_waits_for_the_queue"],
    );
    const [grep, pattern] = playwrightSkipArgs([quarantined]);
    assert.equal(grep, "--grep-invert");
    assert.equal(new RegExp(pattern ?? "").test(fullName("waits |dv/dt| (twice)")), true);
    assert.deepEqual(nodeSkipArgs([quarantined]).slice(0, 1), ["--test-skip-pattern"]);
  });

  it("runs a quarantined test alone in its package, with the timeouts of its suite", () => {
    const unit = entry({ file: "services/ingest/src/recorder/recorder.test.ts", name: "a (b)" });
    assert.deepEqual(runCommand(root, unit), [
      "pnpm",
      "--filter",
      "@gerlines/ingest",
      "exec",
      "vitest",
      "run",
      "src/recorder/recorder.test.ts",
      "-t",
      "a \\(b\\)",
    ]);
    const integration = entry({ file: "packages/db/src/rollups.integration.test.ts" });
    assert.ok(runCommand(root, integration).includes("--test-timeout=60000"));
    const python = { runner: "pytest", file: "pipelines/q/tests/test_b.py", name: "test_x" };
    assert.deepEqual(runCommand(root, python), [
      "uv",
      "run",
      "--frozen",
      "pytest",
      "pipelines/q/tests/test_b.py::test_x",
    ]);
  });
});
