import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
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
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CheckUsageError,
  CONTROL_JOBS,
  changedFiles,
  conditionDecision,
  context,
  describeStep,
  gitleaksReleaseCommands,
  HISTORY_SCAN,
  historyScan,
  LOCAL_JOBS,
  LOCAL_REWRITES,
  localSteps,
  MIGRATING,
  mergeSteps,
  NOT_LOCAL,
  needsDatabase,
  OVERRIDDEN_STEPS,
  pinnedGitleaks,
  plan,
  printPlan,
  printSummary,
  resolveBase,
  runPlan,
  STEP_CONDITIONS,
  stepEnv,
  TOOL_STEPS,
  TURBO_INPUTS,
  toolVersion,
} from "./check.mjs";
import {
  ciAreas,
  jobAreas,
  jobEnv,
  jobIds,
  jobUses,
  listSteps,
  readWorkflow,
} from "./ci-workflow.mjs";
import { throwawayName } from "./throwaway-db.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const workflow = readWorkflow(root);
const contexts = [];
const temps = [];

after(() => {
  for (const ctx of contexts) rmSync(ctx.tmp, { recursive: true, force: true });
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function fakeGitleaks(version) {
  const path = join(tempDir("gerlines-fake-gitleaks-"), "gitleaks");
  writeFileSync(path, `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
  return path;
}

function scratchRepo() {
  const repo = tempDir("gerlines-history-");
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  const commit = (file, text) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), text);
    git("add", "-A");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.org",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      file,
    );
  };
  git("init", "-q", "-b", "main");
  copyFileSync(join(root, ".gitleaks.toml"), join(repo, ".gitleaks.toml"));
  commit("README.md", "scratch\n");
  return { repo, git, commit, pushed: () => git("update-ref", "refs/remotes/origin/main", "HEAD") };
}

const pin = pinnedGitleaks(workflow);

function build(mode, files) {
  const ctx = context(root, { mode, changed: files });
  contexts.push(ctx);
  return { ctx, built: plan(mode, ctx) };
}

function ciSelection(files) {
  const { areas } = ciAreas(workflow, files);
  return [...jobAreas(workflow)]
    .filter(([, area]) => areas[area])
    .map(([job]) => job)
    .sort();
}

const localSelection = (built) => built.jobs.map((job) => job.job).sort();
const ranJobs = (built) =>
  [...new Set(built.steps.map((step) => step.job))].filter((job) => job !== "quarantine").sort();

function sourceOf(job) {
  const uses = jobUses(workflow, job);
  return uses ? readWorkflow(root, uses.replace(/^\.\//, "")) : workflow;
}

describe("check:quick chooses the jobs CI's area map chooses", () => {
  const cases = [
    ["a docs-only diff", ["docs/PLAN.md"], ["policy"]],
    [
      "a one-package diff",
      ["packages/geo/src/curve.ts"],
      ["db", "e2e", "policy", "typescript", "web-build"],
    ],
    ["a Python-only diff", ["pipelines/predict/src/predict/report.py"], ["db", "policy", "python"]],
    ["docs a test reads", ["docs/KEYS.md"], ["policy", "typescript"]],
    ["a README inside a package", ["services/ingest/README.md"], ["policy"]],
    ["a router script", ["services/router/scripts/build.sh"], ["policy", "rail-graph"]],
    ["the uv lock file", ["uv.lock"], ["audit", "db", "policy", "python", "rail-graph"]],
    [
      "the pnpm lock file",
      ["pnpm-lock.yaml"],
      ["audit", "db", "e2e", "policy", "typescript", "web-build"],
    ],
    [
      "a workflow",
      [".github/workflows/ci.yml"],
      ["audit", "db", "e2e", "policy", "python", "rail-graph", "typescript", "web-build"],
    ],
    [
      "the root package file",
      ["package.json"],
      ["audit", "db", "e2e", "policy", "typescript", "web-build"],
    ],
    [
      "a migration",
      ["packages/db/migrations/0099_reference_areas.up.sql"],
      ["db", "policy", "python", "typescript"],
    ],
    ["a check script", ["scripts/check.mjs"], ["policy", "typescript"]],
    [
      "the persons lists a Python test compares",
      ["packages/schema/src/signals/persons.ts"],
      ["db", "e2e", "policy", "python", "typescript", "web-build"],
    ],
    [
      "the signals pipeline",
      ["pipelines/signals/src/gerlines_signals/cells.py", "pipelines/signals/pyproject.toml"],
      ["db", "policy", "python"],
    ],
  ];

  for (const [label, files, expected] of cases) {
    it(`${label}: ${expected.join(", ")}`, () => {
      const { built } = build("quick", files);
      assert.deepEqual(ciSelection(files), expected);
      assert.deepEqual(localSelection(built), expected);
      const run = expected.filter((job) => LOCAL_JOBS[job]?.quick === "run");
      assert.deepEqual(ranJobs(built), run);
      for (const job of built.jobs) {
        assert.equal(job.deferred === undefined, LOCAL_JOBS[job.job]?.quick === "run", job.job);
      }
    });
  }

  it("runs nothing but the policy job on a docs-only diff", () => {
    const { built } = build("quick", ["docs/PLAN.md", "docs/architecture.md"]);
    assert.deepEqual(ranJobs(built), ["policy"]);
    assert.equal(
      built.steps.some((step) =>
        /turbo run|pytest|ruff |db:test|playwright test/.test(describeStep(step)),
      ),
      false,
    );
  });

  it("runs the workflow linters only when a workflow changed", () => {
    const names = (files) => build("quick", files).built.steps.map((step) => step.name);
    assert.equal(names(["docs/PLAN.md"]).includes("Workflow lint (actionlint)"), false);
    assert.equal(names([".github/workflows/ci.yml"]).includes("Workflow lint (actionlint)"), true);
  });

  it("takes every area when no base is found, as CI does", () => {
    const ctx = context(root, { mode: "quick", base: undefined, changed: undefined, env: {} });
    contexts.push(ctx);
    assert.equal(typeof ctx.areas.typescript, "boolean");
  });
});

describe("the local jobs mirror the CI jobs", () => {
  it("names a local counterpart for every job of ci.yml", () => {
    assert.deepEqual(
      [...Object.keys(LOCAL_JOBS), ...CONTROL_JOBS].sort(),
      [...jobIds(workflow)].sort(),
    );
  });

  it("names only CI steps that exist in its exceptions and tool steps", () => {
    for (const [job, steps] of Object.entries(NOT_LOCAL)) {
      const names = listSteps(sourceOf(job), job).map((step) => step.name);
      for (const name of Object.keys(steps)) assert.ok(names.includes(name), `${job}: ${name}`);
    }
    const policy = listSteps(workflow, "policy").map((step) => step.name);
    for (const name of Object.keys(TOOL_STEPS)) assert.ok(policy.includes(name), name);
  });

  it("lists a CI step with a condition of its own as not run locally, unless the condition always holds here", () => {
    const plans = { full: build("full").built, e2e: build("e2e").built };
    const conditioned = jobIds(workflow)
      .filter((id) => !CONTROL_JOBS.includes(id))
      .flatMap((job) =>
        listSteps(sourceOf(job), job)
          .filter((step) => step.run !== undefined && step.if)
          .map((step) => ({ job, step })),
      );
    for (const { job, step } of conditioned.filter(
      (entry) => !(entry.step.if in STEP_CONDITIONS),
    )) {
      const built = job === "e2e" ? plans.e2e : plans.full;
      const at = (entry) => entry.job === job && (entry.ci ?? entry.name) === step.name;
      assert.equal(built.steps.some(at), false, `${job}: ${step.name}`);
      assert.equal(built.skipped.some(at), true, `${job}: ${step.name}`);
    }
    const conditions = new Set(conditioned.map((entry) => entry.step.if));
    for (const condition of Object.keys(STEP_CONDITIONS)) assert.ok(conditions.has(condition));
    const seeded = { name: "Seeded", run: "true\n", if: "github.ref == 'refs/heads/main'" };
    assert.match(conditionDecision(seeded) ?? "", /is not evaluated locally/);
  });

  it("rewrites only what some CI step still contains", () => {
    const scripts = jobIds(workflow).flatMap((job) =>
      listSteps(sourceOf(job), job).map((step) => step.run ?? ""),
    );
    for (const [pattern, , reason] of LOCAL_REWRITES) {
      pattern.lastIndex = 0;
      assert.ok(
        scripts.some((script) => new RegExp(pattern.source).test(script)),
        `${pattern}: ${reason}`,
      );
    }
  });

  it("never runs an exact uv sync that would strip the checkout's other groups", () => {
    const { built } = build("full");
    const syncs = built.steps.map(describeStep).filter((text) => text.includes("uv sync"));
    assert.ok(syncs.length > 0);
    for (const text of syncs) {
      for (const sync of text.match(/uv sync [^;&|]*/g) ?? []) assert.match(sync, /--inexact/);
    }
  });

  it("check:full runs every CI step of every job except e2e, or says why not", () => {
    const { built } = build("full");
    assert.deepEqual(
      built.jobs.filter((job) => job.deferred).map((job) => job.job),
      ["e2e"],
    );
    for (const job of jobIds(workflow).filter((id) => !CONTROL_JOBS.includes(id) && id !== "e2e")) {
      for (const step of listSteps(sourceOf(job), job).filter((entry) => entry.run !== undefined)) {
        const local = built.steps.some((entry) => entry.job === job && entry.ci === step.name);
        const skipped = built.skipped.some(
          (entry) => entry.job === job && entry.name === step.name,
        );
        assert.ok(local || skipped, `${job}: ${step.name}`);
      }
    }
    for (const step of built.steps) {
      assert.equal(describeStep(step).includes("${{"), false, step.name);
      for (const value of Object.values(step.env ?? {})) {
        assert.equal(String(value).includes("${{"), false, step.name);
      }
    }
  });

  it("runs CI's script test and quarantine step, and its own two steps only when CI has none", () => {
    const step = [
      "      - name: Check script tests and the test quarantine",
      `        if: $${"{{"} !cancelled() }}`,
      "        run: |",
      "          node --test scripts/*.test.mjs infra/*.test.mjs",
      "          node scripts/quarantine.mjs check",
      "",
    ].join("\n");
    assert.ok(
      workflow.includes(step),
      "the CI policy job runs the script tests and the quarantine",
    );
    const ctx = context(root, { mode: "quick", changed: ["docs/PLAN.md"] });
    contexts.push(ctx);
    const withCi = plan("quick", ctx).steps.map((entry) => entry.name);
    ctx.workflow = workflow.replace(step, "");
    const without = plan("quick", ctx).steps.map((entry) => entry.name);
    assert.ok(withCi.includes("Check script tests and the test quarantine"));
    assert.equal(withCi.includes("Test quarantine (no expired entry, every test exists)"), false);
    assert.equal(withCi.includes("Check script tests (scripts/*.test.mjs)"), false);
    assert.ok(without.includes("Test quarantine (no expired entry, every test exists)"));
    assert.ok(without.includes("Check script tests (scripts/*.test.mjs)"));
  });

  it("runs every CI step that migrates on a throwaway database, whatever its name", () => {
    const { built } = build("full");
    const migrating = built.steps.filter((step) => MIGRATING.test(describeStep(step)));
    assert.ok(migrating.length > 0);
    for (const step of migrating) {
      assert.deepEqual(
        step.argv?.slice(0, 3),
        ["node", "scripts/throwaway-db.mjs", "--"],
        step.name,
      );
    }
    const ctx = context(root, { mode: "full" });
    contexts.push(ctx);
    ctx.workflow = workflow.replace(
      "Migrate up, down and up again through the CLI",
      "Renamed migration round trip",
    );
    const renamed = plan("full", ctx).steps.find(
      (step) => step.ci === "Renamed migration round trip",
    );
    assert.deepEqual(renamed?.argv?.slice(0, 3), ["node", "scripts/throwaway-db.mjs", "--"]);
  });

  it("finds every CI step it runs differently", () => {
    for (const [job, names] of Object.entries(OVERRIDDEN_STEPS)) {
      const found = listSteps(workflow, job).map((step) => step.name);
      for (const name of names) assert.ok(found.includes(name), `${job}: ${name}`);
    }
  });
});

describe("the database every local step receives", () => {
  const url = (database) => {
    const value = new URL(`postgres://127.0.0.1:5433/${database}`);
    value.username = "gerlines";
    return value.toString();
  };
  const shared = {
    POSTGRES_HOST: "127.0.0.1",
    POSTGRES_PORT: "5433",
    POSTGRES_USER: "gerlines",
    POSTGRES_DB: "gerlines",
    DATABASE_URL: url("gerlines"),
  };
  const namesIn = (env) =>
    [env.POSTGRES_DB, env.DATABASE_URL && new URL(env.DATABASE_URL).pathname.slice(1)].filter(
      (name) => name !== undefined,
    );

  it("is the run's throwaway database in the db job and no database anywhere else", () => {
    for (const mode of ["quick", "full", "e2e", "merge"]) {
      const changed = mode === "quick" ? [".github/workflows/ci.yml"] : undefined;
      const ctx = context(root, { mode, changed, env: { ...process.env, ...shared } });
      contexts.push(ctx);
      ctx.database = shared;
      const name = throwawayName();
      ctx.throwaway = { name, url: url(name) };
      const steps = plan(mode, ctx).steps;
      if (mode === "full") assert.ok(steps.some((step) => step.job === "db"));
      for (const step of steps) {
        const expected = needsDatabase(step) ? [name, name] : [];
        assert.deepEqual(namesIn(stepEnv(step, ctx)), expected, `${mode}: ${step.name}`);
      }
    }
  });

  it("never hands the db job's CI Valkey to a local step, where the world's own Valkey may listen on that port", () => {
    assert.equal(jobEnv(workflow, "db").VALKEY_TEST_URL, "redis://127.0.0.1:6379");
    const env = { ...process.env, ...shared };
    delete env.VALKEY_TEST_URL;
    delete env.GERLINES_VALKEY_TESTS;
    const ctx = context(root, { mode: "full", env });
    contexts.push(ctx);
    ctx.database = shared;
    const name = throwawayName();
    ctx.throwaway = { name, url: url(name) };
    const steps = plan("full", ctx).steps;
    assert.ok(steps.some((step) => step.job === "db"));
    for (const step of steps) {
      const local = stepEnv(step, ctx);
      assert.equal(local.VALKEY_TEST_URL, undefined, step.name);
      assert.equal(local.GERLINES_VALKEY_TESTS, undefined, step.name);
    }
  });

  it("refuses to run a db step outside a throwaway database of its run", () => {
    const ctx = context(root, { mode: "full", env: { ...process.env, ...shared } });
    contexts.push(ctx);
    const step = plan("full", ctx).steps.find((entry) => entry.job === "db");
    assert.throws(() => stepEnv(step, ctx), /runs only inside the throwaway database of its run/);
  });
});

describe("a quarantined test stays visible and is still run once", () => {
  const entries = [
    {
      runner: "vitest",
      file: "packages/geo/test/motion.test.ts",
      name: "never backwards while visible",
      expires: "2026-11-20",
      task: "#75",
    },
    {
      runner: "vitest",
      file: "packages/db/src/rollups.integration.test.ts",
      name: "keeps every level-1 row when paused policies resume together",
      expires: "2026-11-21",
      task: "#75",
    },
  ];
  function withQuarantine(mode, changed) {
    const ctx = context(root, { mode, changed });
    contexts.push(ctx);
    ctx.quarantine = entries;
    return { ctx, built: plan(mode, ctx) };
  }
  const report = (built) => built.steps.find((step) => step.id === "quarantine/report");

  it("ends check:quick with a report-only run of the quarantined tests of the touched packages", () => {
    const { built } = withQuarantine("quick", ["packages/geo/src/curve.ts"]);
    const step = report(built);
    assert.equal(built.steps.at(-1), step);
    assert.deepEqual(step?.argv, [
      "node",
      "scripts/quarantine.mjs",
      "report",
      "packages/geo/test/motion.test.ts",
    ]);
    assert.equal(step?.database, false);
    assert.equal(report(withQuarantine("quick", ["docs/PLAN.md"]).built), undefined);
  });

  it("ends check:full with all of them, in the run's throwaway database when one needs it", () => {
    const step = report(withQuarantine("full").built);
    assert.deepEqual(step?.argv.slice(3), [
      "packages/geo/test/motion.test.ts",
      "packages/db/src/rollups.integration.test.ts",
    ]);
    assert.equal(step?.database, true);
    assert.equal(needsDatabase(step), true);
  });

  it("lists every quarantined test with its expiry in the plan and the summary of every depth", () => {
    for (const mode of ["quick", "full", "e2e", "merge"]) {
      const { ctx, built } = withQuarantine(mode, mode === "quick" ? ["docs/PLAN.md"] : undefined);
      let text = "";
      const write = (chunk) => {
        text += chunk;
      };
      printPlan(built, ctx, write);
      printSummary(built, { ok: true, results: [] }, "0.0", write);
      for (const entry of entries) {
        const line = `quarantined, not run: ${entry.name} (${entry.file}), expires on ${entry.expires}`;
        assert.equal(text.split(line).length - 1, 2, `${mode}: ${entry.name}`);
      }
    }
  });
});

describe("the quarantine reaches the test runners", () => {
  const unit = {
    runner: "vitest",
    file: "services/ingest/src/recorder/recorder.test.ts",
    name: "runRecorder against a local server",
    expires: "2026-11-20",
    task: "#75",
  };
  const integration = {
    runner: "vitest",
    file: "packages/db/src/rollups.integration.test.ts",
    name: "keeps every level-1 row when paused policies resume together",
    expires: "2026-11-20",
    task: "#75",
  };
  function quarantined(mode, changed) {
    const ctx = context(root, { mode, changed });
    contexts.push(ctx);
    ctx.quarantine = [unit, integration];
    return { built: plan(mode, ctx) };
  }

  it("leaves the quarantined recorder test out of the typescript job, and only that test", () => {
    const { built } = quarantined("quick", ["services/ingest/src/recorder/recorder.ts"]);
    const scripts = built.steps.map(describeStep);
    assert.ok(scripts.some((text) => text.includes("--filter=!@gerlines/ingest")));
    const ingest = scripts.find((text) => text.includes("--filter=@gerlines/ingest -- -t"));
    assert.match(ingest ?? "", /runRecorder against a local server/);
    assert.ok(
      scripts.some((text) =>
        /lint typecheck --concurrency=2 --filter=@gerlines\/ingest/.test(text),
      ),
    );
  });

  it("leaves the quarantined rollups test out of the database job", () => {
    const { built } = quarantined("full");
    const db = built.steps.find((step) =>
      step.ci?.startsWith("Integration tests (throwaway database"),
    );
    assert.match(describeStep(db ?? {}), /^pnpm db:test -t .*paused policies resume together/);
  });
});

describe("check:merge", () => {
  const scratch = scratchRepo();
  scratch.pushed();
  const steps = mergeSteps({
    root: scratch.repo,
    env: { GITLEAKS_BIN: fakeGitleaks(pin.version) },
    workflow,
  });
  const built = { mode: "merge", jobs: [], steps, skipped: [] };

  it("covers every step of the merge check it replaces, and the history scan of CI on the unpushed commits", () => {
    const commands = steps.map(describeStep).join("\n");
    for (const expected of [
      /lint-migrations\.mjs/,
      /reuse --no-multiprocessing spdx/,
      /check-data-licences\.mjs/,
      /reuse --no-multiprocessing lint/,
      /node scripts\/check-fixture-persons\.mjs/,
      /pnpm lint:copy/,
      /pnpm lint:root/,
      /^node --test scripts\/check-turbo-inputs\.test\.mjs; node scripts\/check-turbo-inputs\.mjs$/m,
      /pnpm secrets:scan/,
      /gitleaks git --config \.gitleaks\.toml --redact --no-banner --exit-code 1 --verbose --log-opts=origin\/main\.\.HEAD \.$/m,
      /turbo run typecheck/,
      /vitest run src\/legal/,
    ]) {
      assert.match(commands, expected);
    }
    const names = steps.map((step) => step.name);
    assert.ok(
      names.indexOf(TURBO_INPUTS) >= 0 &&
        names.indexOf(TURBO_INPUTS) < names.indexOf("Workspace typecheck"),
    );
    assert.equal(
      names.indexOf(HISTORY_SCAN),
      names.indexOf("Secret scan of the tree (secretlint)") + 1,
    );
  });

  for (const [index, step] of steps.entries()) {
    it(`stops at a seeded failure in step ${index + 1}, ${step.name}, and names it`, async () => {
      const ran = [];
      let text = "";
      const outcome = await runPlan(built, {
        exec: (current) => {
          ran.push(current.id);
          return current === step ? 3 : 0;
        },
        write: () => undefined,
      });
      printSummary(built, outcome, "0.0", (chunk) => {
        text += chunk;
      });
      assert.equal(outcome.ok, false);
      assert.deepEqual(
        ran,
        steps.slice(0, index + 1).map((entry) => entry.id),
      );
      assert.match(text, new RegExp(`FAILED at step ${index + 1} of ${steps.length}, merge: `));
      assert.ok(text.includes(`merge: ${step.name} (exit 3)`));
    });
  }

  it("runs on past a failure only when asked to, and still fails", async () => {
    const outcome = await runPlan(built, {
      exec: (current) => (current === steps[1] ? 1 : 0),
      write: () => undefined,
      keepGoing: true,
    });
    assert.equal(outcome.results.length, steps.length);
    assert.equal(outcome.ok, false);
    assert.equal(outcome.failed?.index, 1);
  });

  it("stops after the running step when a signal arrives, even with --keep-going", async () => {
    let received;
    const ran = [];
    const outcome = await runPlan(built, {
      exec: async (current) => {
        ran.push(current.id);
        if (current === steps[2]) received = "SIGINT";
        return 0;
      },
      write: () => undefined,
      keepGoing: true,
      stopped: () => received,
    });
    let text = "";
    printSummary(built, outcome, "0.0", (chunk) => {
      text += chunk;
    });
    assert.equal(ran.length, 3);
    assert.equal(outcome.signal, "SIGINT");
    assert.match(text, /STOPPED by SIGINT during step 3 of/);
  });

  it("prints its plan and refuses an unknown depth", () => {
    const script = join(root, "scripts/check.mjs");
    const env = {
      ...process.env,
      GITLEAKS_BIN: join(tempDir("gerlines-no-gitleaks-"), "gitleaks"),
    };
    const shown = spawnSync("node", [script, "merge", "--plan"], { encoding: "utf8", env });
    assert.equal(shown.status, 0, shown.stderr);
    const local = localSteps({ root, env, workflow }).steps.length;
    assert.match(shown.stdout, new RegExp(`\\n {2}${11 + local}\\. merge: Web legal tests`));
    assert.match(shown.stdout, new RegExp(`skipped merge: ${RegExp.escape(HISTORY_SCAN)} \\(`));
    for (const line of gitleaksReleaseCommands(pin))
      assert.ok(shown.stdout.includes(`     ${line}\n`));
    assert.equal(spawnSync("node", [script, "deep"], { encoding: "utf8" }).status, 2);
  });
});

describe("the history secret scan of check:merge", () => {
  const scan = (repo, env) => historyScan({ root: repo, env, workflow });
  const emptyPath = () => tempDir("gerlines-empty-path-");

  it("reads the pinned version and checksum from the policy job of ci.yml", () => {
    assert.match(pin.version ?? "", /^\d+\.\d+\.\d+$/);
    assert.match(pin.sha256 ?? "", /^[0-9a-f]{64}$/);
    assert.ok(workflow.includes(`GITLEAKS_VERSION: "${pin.version}"`));
    assert.ok(workflow.includes(`GITLEAKS_SHA256: ${pin.sha256}`));
  });

  it("runs the gitleaks of GITLEAKS_BIN, then GERLINES_TOOLS_DIR, then PATH, at the pinned version", () => {
    const { repo, pushed } = scratchRepo();
    pushed();
    const fromBin = fakeGitleaks(pin.version);
    const fromTools = fakeGitleaks(pin.version);
    const fromPath = fakeGitleaks(pin.version);
    const env = {
      GITLEAKS_BIN: fromBin,
      GERLINES_TOOLS_DIR: dirname(fromTools),
      PATH: [emptyPath(), dirname(fromPath)].join(delimiter),
    };
    assert.equal(scan(repo, env).step?.argv[0], fromBin);
    assert.equal(scan(repo, { ...env, GITLEAKS_BIN: "" }).step?.argv[0], fromTools);
    assert.equal(scan(repo, { PATH: env.PATH }).step?.argv[0], fromPath);
    assert.equal(scan(repo, env).skipped, undefined);
  });

  it("is skipped with its reason and the two commands that fetch and verify the pinned release", () => {
    const { repo, pushed } = scratchRepo();
    pushed();
    const cases = [
      [{ PATH: emptyPath() }, /no gitleaks found in GITLEAKS_BIN, GERLINES_TOOLS_DIR or PATH/],
      [{ GITLEAKS_BIN: join(emptyPath(), "gitleaks") }, /does not answer gitleaks version/],
      [
        { GITLEAKS_BIN: fakeGitleaks("8.29.0") },
        new RegExp(
          `is gitleaks 8\\.29\\.0, \\.github/workflows/ci\\.yml pins ${RegExp.escape(pin.version)}`,
        ),
      ],
    ];
    for (const [env, reason] of cases) {
      const result = scan(repo, env);
      assert.equal(result.step, undefined);
      assert.equal(result.skipped?.name, HISTORY_SCAN);
      assert.match(result.skipped?.reason ?? "", reason);
      assert.deepEqual(result.skipped?.commands, gitleaksReleaseCommands(pin));
    }
    const { repo: unpushed } = scratchRepo();
    const result = scan(unpushed, { GITLEAKS_BIN: fakeGitleaks(pin.version) });
    assert.match(result.skipped?.reason ?? "", /this clone has no origin\/main/);
  });

  it("follows the pin when ci.yml changes it, and never downloads by itself", () => {
    const { repo, pushed } = scratchRepo();
    pushed();
    const bumped = workflow.replace(
      `GITLEAKS_VERSION: "${pin.version}"`,
      'GITLEAKS_VERSION: "9.0.0"',
    );
    const result = historyScan({
      root: repo,
      env: { GITLEAKS_BIN: fakeGitleaks(pin.version) },
      workflow: bumped,
    });
    assert.match(result.skipped?.reason ?? "", /pins 9\.0\.0/);
    const [fetch, verify] = result.skipped?.commands ?? [];
    assert.match(fetch ?? "", /\/download\/v9\.0\.0\/gitleaks_9\.0\.0_\w+_\w+\.tar\.gz /);
    assert.ok(verify?.includes(`grep -qx '${pin.sha256}  gitleaks_9.0.0_linux_x64.tar.gz'`));
    const tools = tempDir("gerlines-download-trap-");
    const marker = join(tools, "downloaded");
    for (const name of ["curl", "wget", "gh"]) {
      writeFileSync(join(tools, name), `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, { mode: 0o755 });
    }
    const missing = scan(repo, { PATH: tools });
    assert.match(missing.skipped?.reason ?? "", /no gitleaks found/);
    assert.equal(existsSync(marker), false);
  });

  it("names the archive of this platform and checks it against the release list that holds the pinned hash", () => {
    const [darwinFetch, darwinVerify] = gitleaksReleaseCommands(pin, "darwin", "arm64");
    assert.ok(darwinFetch.endsWith(`gitleaks_${pin.version}_checksums.txt`));
    assert.ok(darwinFetch.includes(`gitleaks_${pin.version}_darwin_arm64.tar.gz`));
    assert.match(darwinVerify, /\| shasum -a 256 --check && tar -xzf /);
    const [, linuxVerify] = gitleaksReleaseCommands(pin, "linux", "x64");
    assert.match(linuxVerify, /\| sha256sum --check --strict && tar -xzf /);
    assert.ok(
      linuxVerify.startsWith(`grep -qx '${pin.sha256}  gitleaks_${pin.version}_linux_x64.tar.gz'`),
    );
  });

  it("says in the last line of a passing summary that the history scan did not run", () => {
    const { repo, pushed } = scratchRepo();
    pushed();
    const summary = (env) => {
      const ctx = context(root, { mode: "merge", env });
      contexts.push(ctx);
      ctx.root = repo;
      const built = plan("merge", ctx);
      let text = "";
      printSummary(built, { ok: true, results: [] }, "0.0", (chunk) => {
        text += chunk;
      });
      return text.trimEnd().split("\n");
    };
    const without = summary({ PATH: emptyPath() });
    assert.equal(without.at(-1), `check:merge passed without ${HISTORY_SCAN} (not run, see above)`);
    assert.ok(without.includes(`  ${gitleaksReleaseCommands(pin)[1]}`));
    const withScan = summary({ GITLEAKS_BIN: fakeGitleaks(pin.version) });
    assert.equal(withScan.at(-1), "check:merge passed");
  });

  const pathDirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  const real = [process.env.GITLEAKS_BIN, ...pathDirs.map((dir) => join(dir, "gitleaks"))].find(
    (path) => path && existsSync(path) && toolVersion(path) === pin.version,
  );
  const fixtures = JSON.parse(
    readFileSync(join(root, "packages/config/secret-fixtures.json"), "utf8"),
  );
  const token = (name) => {
    const { parts, join: glue, repeat } = fixtures.tokens[name];
    return parts.join(glue).repeat(repeat);
  };
  const header = (value) => `const headers = { "DB-Api-Key": "${value}" };\n`;

  it("fails on an invented key committed since origin/main with the rule, file and line, the value redacted", {
    skip: real ? false : `no gitleaks ${pin.version} in GITLEAKS_BIN or PATH`,
  }, () => {
    const run = (repo) => {
      const step = scan(repo, { GITLEAKS_BIN: real }).step;
      assert.ok(step);
      const result = spawnSync(step.argv[0], step.argv.slice(1), { cwd: repo, encoding: "utf8" });
      return { status: result.status, text: `${result.stdout}${result.stderr}` };
    };
    const invented = token("hex32");
    const sequential = "0123456789abcdef".repeat(2);

    const seeded = scratchRepo();
    seeded.pushed();
    seeded.commit("src/client.ts", header(invented));
    const found = run(seeded.repo);
    assert.equal(found.status, 1, found.text);
    assert.match(found.text, /RuleID:\s+gerlines-db-api-marketplace-header/);
    assert.match(found.text, /File:\s+src\/client\.ts/);
    assert.match(found.text, /Line:\s+1\b/);
    assert.match(found.text, /REDACTED/);
    assert.equal(found.text.includes(invented), false);

    const allowed = scratchRepo();
    allowed.pushed();
    allowed.commit("src/client.ts", header(sequential));
    assert.equal(run(allowed.repo).status, 0);

    const pushedBefore = scratchRepo();
    pushedBefore.commit("src/client.ts", header(invented));
    pushedBefore.pushed();
    pushedBefore.commit("docs/later.md", "later\n");
    const outside = run(pushedBefore.repo);
    assert.equal(outside.status, 0, outside.text);
    assert.match(outside.text, /1 commits scanned/);
  });
});

describe("the local steps of check:merge", () => {
  const extra = { id: "merge/extra", job: "merge", name: "Extra", argv: ["true"] };

  it("are none without a local file", () => {
    assert.deepEqual(localSteps({}, {}), { steps: [], skipped: [] });
  });

  it("run after the secret scans and before the typecheck", () => {
    const local = localSteps({}, { mergeSteps: () => ({ steps: [extra] }) });
    const names = mergeSteps({ root, env: {}, workflow }, {}, local).map((step) => step.name);
    assert.equal(names.indexOf("Extra"), names.indexOf("Workspace typecheck") - 1);
    assert.ok(names.indexOf("Extra") > names.indexOf("Secret scan of the tree (secretlint)"));
  });
});

describe("the diff of check:quick", () => {
  it("takes the merge base with main and every committed, staged, unstaged and untracked change", () => {
    const repo = mkdtempSync(join(tmpdir(), "gerlines-diff-"));
    const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
    const write = (file, text) => {
      mkdirSync(dirname(join(repo, file)), { recursive: true });
      writeFileSync(join(repo, file), text);
    };
    const commit = (message) =>
      git("-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "-q", "-am", message);
    try {
      git("init", "-q", "-b", "main");
      for (const file of ["kept.txt", "gone.txt", "edited.txt"]) write(file, "a");
      git("add", "-A");
      commit("base");
      git("checkout", "-q", "-b", "work");
      write("docs/committed.md", "b");
      git("add", "-A");
      commit("work");
      write("staged.txt", "c");
      git("add", "staged.txt");
      write("edited.txt", "d");
      unlinkSync(join(repo, "gone.txt"));
      write("new/untracked.txt", "e");
      const base = resolveBase(repo);
      assert.equal(base?.ref, "main");
      assert.deepEqual(changedFiles(repo, base?.sha ?? ""), [
        "docs/committed.md",
        "edited.txt",
        "gone.txt",
        "new/untracked.txt",
        "staged.txt",
      ]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("names an unknown base or a history without a common commit in one line", () => {
    const repo = mkdtempSync(join(tmpdir(), "gerlines-diff-"));
    const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
    const commit = (file) => {
      writeFileSync(join(repo, file), file);
      git("add", "-A");
      git("-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "-q", "-m", file);
    };
    try {
      git("init", "-q", "-b", "main");
      commit("a.txt");
      git("checkout", "-q", "--orphan", "work");
      git("rm", "-q", "-r", "--cached", ".");
      commit("b.txt");
      assert.throws(() => resolveBase(repo, "nope"), CheckUsageError);
      assert.throws(() => resolveBase(repo), /main and HEAD share no commit/);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("exits 2 with one line and leaves no temp folder on a bad base", () => {
    const folders = () =>
      readdirSync(tmpdir()).filter((name) => name.startsWith("gerlines-check-"));
    const before = new Set(folders());
    const run = spawnSync("node", [join(root, "scripts/check.mjs"), "quick", "--base", "nope"], {
      encoding: "utf8",
    });
    assert.equal(run.status, 2);
    assert.equal(run.stderr.trim().split("\n").length, 1);
    assert.match(run.stderr, /^check:quick: no commit named nope/);
    assert.deepEqual(
      folders().filter((name) => !before.has(name)),
      [],
    );
  });
});
