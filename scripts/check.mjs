#!/usr/bin/env node
// Local checks at four depths, built from the CI workflow itself so local and CI choose the same jobs:
//   quick  the jobs CI's area map selects for the diff against a base (merge base with main by default, plus
//          uncommitted and untracked files): the CI step scripts of policy, typescript, python and rail-graph;
//          db, web-build, e2e and audit are named with the command that runs them
//   full   every job CI runs by hand (mode all) except e2e, the database tests included
//   e2e    the web build and the end-to-end suite on this machine
//   merge  the repository checks after a merge: migrations, licences, fixture persons, copy, root lint, turbo test inputs, secrets of the
//          tree and of the commits since origin/main (gitleaks at the version ci.yml pins, skipped with the commands that fetch it
//          when it is missing), the steps of a check.local.mjs beside this file, where a checkout has one, typecheck, the legal page test
// Every depth stops at the first failing step and names it (`--keep-going` runs on). Quarantined tests are left out
// (scripts/test-quarantine.json). `--plan` prints the steps without running them.
// Usage: node scripts/check.mjs <quick|full|e2e|merge> [--base <ref>] [--plan] [--keep-going]
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { cpus, loadavg, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ciAreas,
  jobAreas,
  jobEnv,
  jobIds,
  jobUses,
  listSteps,
  readWorkflow,
  WORKFLOW,
} from "./ci-workflow.mjs";
import {
  isIntegration,
  loadQuarantine,
  nodeSkipArgs,
  packageOf,
  playwrightSkipArgs,
  pytestDeselectArgs,
  vitestSkipArgs,
} from "./quarantine.mjs";
import { DATABASE_KEYS, databaseEnv, openThrowaway, signalExit } from "./throwaway-db.mjs";

export const MODES = ["quick", "full", "e2e", "merge"];
export const CONTROL_JOBS = ["changes", "ci-ok"];
const RUN = "run";

export const LOCAL_JOBS = {
  policy: { quick: RUN, full: RUN },
  typescript: { quick: RUN, full: RUN },
  python: { quick: RUN, full: RUN },
  db: { quick: "pnpm check:full (database on 127.0.0.1:5433, several minutes)", full: RUN },
  "rail-graph": { quick: RUN, full: RUN },
  "web-build": { quick: "pnpm check:e2e", full: RUN },
  e2e: { quick: "pnpm check:e2e", full: "pnpm check:e2e" },
  audit: { quick: "pnpm check:full (asks the npm and PyPI advisory services)", full: RUN },
};

export const NOT_LOCAL = {
  policy: {
    "Install dependencies": "the checkout's own pnpm install and uv sync",
    "Install pinned actionlint, gitleaks and zizmor":
      "the tools come from PATH or GERLINES_TOOLS_DIR (docs/development.md)",
  },
  typescript: {
    "Install dependencies": "the checkout's own pnpm install",
    "Prune turbo cache entries older than 7 days before saving":
      "would delete entries of the local turbo cache that other checkouts share",
  },
  python: { "Install Python dependencies": "uv run --frozen syncs the environment" },
  db: {
    "Install dependencies": "the checkout's own pnpm install",
    "Raise the database worker limits to match infra/compose.yaml":
      "the local database runs from infra/compose.yaml with these limits",
  },
  "rail-graph": {
    "Install the rail graph group": "uv run --frozen --group rail-graph syncs the group",
  },
  "web-build": { "Install dependencies": "the checkout's own pnpm install" },
  e2e: {
    "Install dependencies": "the checkout's own pnpm install",
    "Make the Linux baselines of the visual tests":
      "baselines are made in the CI container by the workflow's dispatch input",
  },
};

export const LOCAL_REWRITES = [
  [
    /\breuse lint\b/g,
    "reuse --no-multiprocessing lint",
    "process pools are blocked in some sandboxes",
  ],
  [
    /\breuse spdx\b/g,
    "reuse --no-multiprocessing spdx",
    "process pools are blocked in some sandboxes",
  ],
  [
    /\buv sync --locked\b(?! --inexact)/g,
    "uv sync --locked --inexact",
    "an exact sync removes the groups of the checkout's environment that the step does not name, such as rail-graph",
  ],
  [
    /--log-opts="--all"/g,
    '--log-opts="HEAD"',
    "a local clone holds every worktree's branches and stashes; HEAD is the history that will be pushed",
  ],
];

const EXPRESSION = "${{";

export const TOOL_STEPS = {
  "Workflow lint (actionlint)": { tool: "actionlint", quickWhen: ".github/" },
  "Workflow security lint (zizmor, offline)": { tool: "zizmor", quickWhen: ".github/" },
  "Secret rule fixtures (gitleaks)": { tool: "gitleaks" },
  "Secret scan of the full history (gitleaks)": { tool: "gitleaks" },
};

const TURBO_STEP = "Lint, typecheck, test (includes the secret rule fixtures)";
const SUITE_STEP = "Run the suite on the build";
export const OVERRIDDEN_STEPS = { typescript: [TURBO_STEP], e2e: [SUITE_STEP] };
export const MIGRATING = /\bdb:(?:migrate|rollback|reset)\b/;

export function repoRoot() {
  return resolve(join(dirname(fileURLToPath(import.meta.url)), ".."));
}

function git(root, args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

function refExists(root, ref) {
  try {
    git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

export class CheckUsageError extends Error {}

function mergeBase(root, ref) {
  if (!refExists(root, ref)) throw new CheckUsageError(`no commit named ${ref}; pass --base <ref>`);
  try {
    return { ref, sha: git(root, ["merge-base", ref, "HEAD"]) };
  } catch {
    throw new CheckUsageError(
      `${ref} and HEAD share no commit (a shallow clone or unrelated history); fetch more history or pass --base <ref>`,
    );
  }
}

export function resolveBase(root, explicit) {
  if (explicit) return mergeBase(root, explicit);
  const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const candidates = branch === "main" ? ["origin/main"] : ["main", "origin/main"];
  const ref = candidates.find((candidate) => refExists(root, candidate));
  return ref ? mergeBase(root, ref) : undefined;
}

const nulList = (text) => text.split("\0").filter(Boolean);

export function changedFiles(root, baseSha) {
  const changed = nulList(
    execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", baseSha], {
      cwd: root,
      encoding: "utf8",
    }),
  );
  const untracked = nulList(
    execFileSync("git", ["ls-files", "--others", "--exclude-standard", "-z"], {
      cwd: root,
      encoding: "utf8",
    }),
  );
  return [...new Set([...changed, ...untracked])].sort();
}

export function findTool(name, env = process.env) {
  const dirs = [env.GERLINES_TOOLS_DIR, ...(env.PATH ?? "").split(delimiter)].filter(Boolean);
  return dirs.some((dir) => existsSync(join(dir, name)));
}

function shellQuote(value) {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

const command = (argv) => argv.map(shellQuote).join(" ");

function localScript(run) {
  return LOCAL_REWRITES.reduce(
    (text, [pattern, replacement]) => text.replace(pattern, replacement),
    run,
  );
}

function literalEnv(env) {
  return Object.fromEntries(
    Object.entries(env).filter(([, value]) => !String(value).includes(EXPRESSION)),
  );
}

function missingTool(base, tool) {
  const message = `${tool} is not installed: put the version pinned in ${WORKFLOW} on PATH or in GERLINES_TOOLS_DIR\n`;
  return {
    ...base,
    argv: ["node", "-e", `process.stderr.write(${JSON.stringify(message)}); process.exit(127)`],
    script: undefined,
  };
}

function quarantineFor(ctx, runner, filter = () => true) {
  return ctx.quarantine.filter((entry) => entry.runner === runner && filter(entry));
}

function unitPackages(ctx) {
  const byPackage = new Map();
  for (const entry of quarantineFor(ctx, "vitest", (entry) => !isIntegration(entry))) {
    const pkg = packageOf(ctx.root, entry.file);
    if (!pkg) continue;
    byPackage.set(pkg.name, [...(byPackage.get(pkg.name) ?? []), entry]);
  }
  return byPackage;
}

function turboSteps(base, ctx) {
  const byPackage = unitPackages(ctx);
  if (byPackage.size === 0) return [base];
  const turbo = (base.script ?? "").trim();
  const names = [...byPackage.keys()];
  const steps = [
    {
      ...base,
      name: `${base.name}, without ${names.join(", ")}`,
      script: `${turbo} ${names.map((name) => `--filter=!${name}`).join(" ")}\n`,
    },
    {
      ...base,
      name: `Lint and typecheck of ${names.join(", ")}`,
      script: `${turbo.replace(" test ", " ")} ${names.map((name) => `--filter=${name}`).join(" ")}\n`,
    },
  ];
  for (const [name, entries] of byPackage) {
    steps.push({
      ...base,
      name: `Tests of ${name} without the quarantined (${entries.map((entry) => entry.name).join(", ")})`,
      script: `${command(["pnpm", "turbo", "run", "test", "--concurrency=2", `--filter=${name}`, "--", ...vitestSkipArgs(entries)])}\n`,
    });
  }
  return steps;
}

function integrationScript(script, ctx) {
  const match = /^pnpm (?:db:test|--filter (@gerlines\/[\w-]+) test:integration)\s*$/.exec(
    script.trim(),
  );
  if (!match) return script;
  const pkgName = match[1] ?? "@gerlines/db";
  const entries = quarantineFor(
    ctx,
    "vitest",
    (entry) => isIntegration(entry) && packageOf(ctx.root, entry.file)?.name === pkgName,
  );
  return entries.length === 0 ? script : `${script.trim()} ${command(vitestSkipArgs(entries))}\n`;
}

function stepFromCi(job, ciStep, ctx) {
  const base = {
    id: `${job}/${ciStep.name}`,
    job,
    name: ciStep.name,
    ci: ciStep.name,
    script: localScript(ciStep.run ?? ""),
    env: literalEnv(ciStep.env),
    shownEnv: literalEnv(ciStep.env),
  };
  const tool = TOOL_STEPS[ciStep.name]?.tool;
  if (tool && !findTool(tool, ctx.env)) return [missingTool(base, tool)];
  if (job === "typescript" && ciStep.name === TURBO_STEP) return turboSteps(base, ctx);
  if (MIGRATING.test(base.script)) {
    return [
      {
        ...base,
        argv: ["node", "scripts/throwaway-db.mjs", "--", "bash", "-e", "-c", base.script],
        script: undefined,
      },
    ];
  }
  if (job === "db") return [{ ...base, script: integrationScript(base.script, ctx) }];
  if (job === "e2e" && ciStep.name === SUITE_STEP) {
    const argv = ["pnpm", "--filter", "@gerlines/web", "exec", "playwright", "test"];
    return [
      {
        ...base,
        argv: [...argv, ...playwrightSkipArgs(quarantineFor(ctx, "playwright"))],
        script: undefined,
      },
    ];
  }
  return [base];
}

export const STEP_CONDITIONS = {
  [`${EXPRESSION} !cancelled() }}`]:
    "true on every run that was not cancelled; a local run stops at the first failure instead",
  [`${EXPRESSION} !inputs.update-e2e-baselines }}`]:
    "true on every push; the input exists only on a run by hand",
};

export function conditionDecision(ciStep) {
  if (!ciStep.if || ciStep.if in STEP_CONDITIONS) return undefined;
  return `its own condition ${ciStep.if} is not evaluated locally`;
}

function toolDecision(ciStep, mode, ctx) {
  const tool = TOOL_STEPS[ciStep.name];
  if (!tool) return undefined;
  if (
    mode === "quick" &&
    tool.quickWhen &&
    !ctx.changed.some((file) => file.startsWith(tool.quickWhen))
  ) {
    return `no file under ${tool.quickWhen} changed`;
  }
  if (mode === "quick" && !tool.quickWhen && !findTool(tool.tool, ctx.env)) {
    return `${tool.tool} is not installed (CI runs it; pnpm check:full needs it)`;
  }
  return undefined;
}

function jobSource(job, ctx) {
  const uses = jobUses(ctx.workflow, job);
  if (!uses) return { text: ctx.workflow, job };
  const path = uses.replace(/^\.\//, "");
  return { text: readWorkflow(ctx.root, path), job };
}

const DATABASE_JOB_KEYS = ["GERLINES_DB_TESTS"];

function jobLocalEnv(job, source) {
  const env = literalEnv(jobEnv(source.text, source.job));
  const local = {};
  for (const [key, value] of Object.entries(env)) {
    if (DATABASE_KEYS.includes(key)) continue;
    if (job !== "db" || DATABASE_JOB_KEYS.includes(key)) local[key] = value;
  }
  return local;
}

export const DATABASE_JOB = "db";

export function stepEnv(step, ctx) {
  const tools = ctx.env.GERLINES_TOOLS_DIR;
  const env = {
    ...ctx.env,
    RUNNER_TEMP: ctx.tmp,
    PATH: tools ? `${tools}${delimiter}${ctx.env.PATH ?? ""}` : ctx.env.PATH,
    ...step.env,
  };
  for (const key of DATABASE_KEYS) delete env[key];
  if (!needsDatabase(step)) return env;
  if (!ctx.throwaway) {
    throw new Error(`the ${DATABASE_JOB} job runs only inside the throwaway database of its run`);
  }
  for (const key of ["POSTGRES_HOST", "POSTGRES_PORT", "POSTGRES_USER", "POSTGRES_PASSWORD"]) {
    if (ctx.database[key] !== undefined) env[key] = ctx.database[key];
  }
  return { ...env, POSTGRES_DB: ctx.throwaway.name, DATABASE_URL: ctx.throwaway.url };
}

export function ciJobSteps(job, mode, ctx) {
  const source = jobSource(job, ctx);
  const env = jobLocalEnv(job, source);
  const steps = [];
  const skipped = [];
  for (const ciStep of listSteps(source.text, source.job)) {
    if (ciStep.run === undefined) continue;
    const reason =
      NOT_LOCAL[job]?.[ciStep.name] ?? conditionDecision(ciStep) ?? toolDecision(ciStep, mode, ctx);
    if (reason) {
      skipped.push({ job, name: ciStep.name, reason });
      continue;
    }
    for (const step of stepFromCi(job, ciStep, ctx)) {
      steps.push({ ...step, env: { ...env, ...step.env } });
    }
  }
  return { steps, skipped };
}

export function scriptTests(root) {
  return readdirSync(join(root, "scripts"))
    .filter((file) => file.endsWith(".test.mjs"))
    .sort()
    .map((file) => `scripts/${file}`);
}

function policyExtras(ctx) {
  const ciScripts = listSteps(ctx.workflow, "policy").map((step) => step.run ?? "");
  const inCi = (marker) => ciScripts.some((script) => script.includes(marker));
  const extras = [
    {
      id: "policy/script-tests",
      job: "policy",
      name: "Check script tests (scripts/*.test.mjs)",
      marker: "node --test scripts/*.test.mjs",
      argv: [
        "node",
        "--test",
        ...nodeSkipArgs(quarantineFor(ctx, "node")),
        ...scriptTests(ctx.root),
      ],
    },
    {
      id: "policy/quarantine",
      job: "policy",
      name: "Test quarantine (no expired entry, every test exists)",
      marker: "node scripts/quarantine.mjs check",
      argv: ["node", "scripts/quarantine.mjs", "check"],
    },
  ];
  return extras.filter((extra) => !inCi(extra.marker));
}

function selectedJobs(mode, ctx) {
  const gates = jobAreas(ctx.workflow);
  return jobIds(ctx.workflow)
    .filter((job) => !CONTROL_JOBS.includes(job))
    .map((job) => {
      const area = gates.get(job);
      const wanted = mode === "full" || (area ? ctx.areas[area] === true : false);
      return { job, area, wanted, local: LOCAL_JOBS[job]?.[mode] };
    });
}

function areaPlan(mode, ctx) {
  const jobs = [];
  const steps = [];
  const skipped = [];
  for (const selected of selectedJobs(mode, ctx)) {
    if (!selected.wanted) continue;
    if (selected.local === undefined)
      throw new Error(`${WORKFLOW} job ${selected.job} has no local counterpart`);
    if (selected.local !== RUN) {
      jobs.push({ ...selected, deferred: selected.local });
      continue;
    }
    const built = ciJobSteps(selected.job, mode, ctx);
    const extras = selected.job === "policy" ? policyExtras(ctx) : [];
    jobs.push({ ...selected, steps: built.steps.length + extras.length });
    steps.push(...built.steps, ...extras);
    skipped.push(...built.skipped);
  }
  steps.push(...quarantineReport(mode, ctx));
  return { jobs, steps, skipped };
}

function entryDir(root, entry) {
  return packageOf(root, entry.file)?.dir ?? entry.file.split("/").slice(0, 2).join("/");
}

export function touchedEntries(ctx) {
  return ctx.quarantine.filter((entry) => {
    const dir = entryDir(ctx.root, entry);
    return ctx.changed.some((file) => file.startsWith(`${dir}/`));
  });
}

export const REPORT_STEP = "Quarantined tests, run once, report only";

function quarantineReport(mode, ctx) {
  const entries = mode === "full" ? ctx.quarantine : touchedEntries(ctx);
  if (entries.length === 0) return [];
  return [
    {
      id: "quarantine/report",
      job: "quarantine",
      name: `${REPORT_STEP} (${entries.length})`,
      argv: [
        "node",
        "scripts/quarantine.mjs",
        "report",
        ...new Set(entries.map((entry) => entry.file)),
      ],
      database: entries.some(isIntegration),
    },
  ];
}

function e2ePlan(ctx) {
  const build = ciJobSteps("web-build", "e2e", ctx);
  const suite = ciJobSteps("e2e", "e2e", ctx);
  return {
    jobs: [
      { job: "web-build", wanted: true, steps: build.steps.length },
      { job: "e2e", wanted: true, steps: suite.steps.length },
    ],
    steps: [...build.steps, ...suite.steps],
    skipped: [...build.skipped, ...suite.skipped],
  };
}

export const HISTORY_SCAN = "History secret scan of the commits since origin/main (gitleaks)";
export const HISTORY_BASE = "origin/main";

export function pinnedGitleaks(workflow) {
  const env = jobEnv(workflow, "policy");
  return { version: env.GITLEAKS_VERSION, sha256: env.GITLEAKS_SHA256 };
}

export function gitleaksCandidate(env) {
  if (env.GITLEAKS_BIN) return { path: env.GITLEAKS_BIN, from: "GITLEAKS_BIN" };
  const dirs = [
    ...(env.GERLINES_TOOLS_DIR ? [[env.GERLINES_TOOLS_DIR, "GERLINES_TOOLS_DIR"]] : []),
    ...(env.PATH ?? "")
      .split(delimiter)
      .filter(Boolean)
      .map((dir) => [dir, "PATH"]),
  ];
  for (const [dir, from] of dirs) {
    const path = join(dir, "gitleaks");
    if (existsSync(path)) return { path, from };
  }
  return undefined;
}

export function toolVersion(path) {
  const result = spawnSync(path, ["version"], { encoding: "utf8", timeout: 10_000 });
  if (result.error || result.status !== 0) return undefined;
  return result.stdout.trim().replace(/^v/, "");
}

export function gitleaksReleaseCommands(pin, platform = process.platform, arch = process.arch) {
  const version = pin.version;
  const url = `https://github.com/gitleaks/gitleaks/releases/download/v${version}`;
  const sums = `gitleaks_${version}_checksums.txt`;
  const archive = `gitleaks_${version}_${platform === "win32" ? "windows" : platform}_${arch}.tar.gz`;
  const pinned = `gitleaks_${version}_linux_x64.tar.gz`;
  const sha256 = platform === "darwin" ? "shasum -a 256 --check" : "sha256sum --check --strict";
  return [
    `curl -sSfL --remote-name-all ${url}/${archive} ${url}/${sums}`,
    `grep -qx '${pin.sha256}  ${pinned}' ${sums} && grep ' ${archive}$' ${sums} | ${sha256} && tar -xzf ${archive} gitleaks`,
  ];
}

export function historyScan(ctx) {
  const pin = pinnedGitleaks(ctx.workflow);
  const skip = (reason) => ({
    skipped: {
      job: "merge",
      name: HISTORY_SCAN,
      reason,
      commands: pin.version && pin.sha256 ? gitleaksReleaseCommands(pin) : [],
    },
  });
  if (!pin.version || !pin.sha256) {
    return skip(`the policy job of ${WORKFLOW} pins no GITLEAKS_VERSION and GITLEAKS_SHA256`);
  }
  const fetchHint = `fetch and verify gitleaks ${pin.version} with the two commands below, then put it on PATH or name it in GITLEAKS_BIN`;
  const found = gitleaksCandidate(ctx.env);
  if (!found)
    return skip(`no gitleaks found in GITLEAKS_BIN, GERLINES_TOOLS_DIR or PATH: ${fetchHint}`);
  const version = toolVersion(found.path);
  if (version === undefined) {
    return skip(
      `${found.path} (from ${found.from}) does not answer gitleaks version: ${fetchHint}`,
    );
  }
  if (version !== pin.version) {
    return skip(
      `${found.path} (from ${found.from}) is gitleaks ${version}, ${WORKFLOW} pins ${pin.version}: ${fetchHint}`,
    );
  }
  if (!refExists(ctx.root, HISTORY_BASE)) {
    return skip(
      `this clone has no ${HISTORY_BASE}; fetch it to scan the commits that are not pushed yet`,
    );
  }
  return {
    step: {
      id: "merge/history-secrets",
      job: "merge",
      name: HISTORY_SCAN,
      argv: [
        found.path,
        "git",
        "--config",
        ".gitleaks.toml",
        "--redact",
        "--no-banner",
        "--exit-code",
        "1",
        "--verbose",
        `--log-opts=${HISTORY_BASE}..HEAD`,
        ".",
      ],
    },
  };
}

const LOCAL_FILE = join(dirname(fileURLToPath(import.meta.url)), "check.local.mjs");
const localModule = existsSync(LOCAL_FILE) ? await import(pathToFileURL(LOCAL_FILE).href) : {};

/** The steps a checkout adds to check:merge in its own check.local.mjs beside this file, and what that file had to skip. */
export function localSteps(ctx, { mergeSteps: own } = localModule) {
  const helpers = {
    findTool,
    gitleaksCandidate,
    gitleaksReleaseCommands,
    pinnedGitleaks,
    shellQuote,
  };
  return { steps: [], skipped: [], ...own?.(ctx, helpers) };
}

export const TURBO_INPUTS =
  "Turbo test inputs cover every file a test reads outside its package (the check and its tests)";

export function mergeSteps(ctx, history = historyScan(ctx), local = localSteps(ctx)) {
  const step = (id, name, argv) => ({ id: `merge/${id}`, job: "merge", name, argv });
  return [
    step("quarantine", "Test quarantine (no expired entry, every test exists)", [
      "node",
      "scripts/quarantine.mjs",
      "check",
    ]),
    step(
      "migrations",
      "Migration lint (pairs and numbers, applied files unchanged, contract markers)",
      ["node", "scripts/lint-migrations.mjs"],
    ),
    {
      id: "merge/data-licences",
      job: "merge",
      name: "Data licence guard over the REUSE SPDX document (no data file only under the AGPL catch-all)",
      script: [
        'spdx_dir="$(mktemp -d -t gerlines-reuse.XXXXXX)"',
        "trap 'rm -rf \"$spdx_dir\"' EXIT",
        'uv run --frozen reuse --no-multiprocessing spdx --output "$spdx_dir/reuse.spdx"',
        'node scripts/check-data-licences.mjs "$spdx_dir/reuse.spdx"',
        "",
      ].join("\n"),
    },
    step("reuse-lint", "REUSE lint", [
      "uv",
      "run",
      "--frozen",
      "reuse",
      "--no-multiprocessing",
      "lint",
    ]),
    step(
      "fixture-persons",
      "Fixture persons lint (no persons code beside a real stop, train or time)",
      ["node", "scripts/check-fixture-persons.mjs"],
    ),
    step("copy-lint", "Copy lint", ["pnpm", "lint:copy"]),
    step("root-lint", "Root lint (Biome on root files and scripts)", ["pnpm", "lint:root"]),
    {
      id: "merge/turbo-inputs",
      job: "merge",
      name: TURBO_INPUTS,
      script: [
        "node --test scripts/check-turbo-inputs.test.mjs",
        "node scripts/check-turbo-inputs.mjs",
        "",
      ].join("\n"),
    },
    step("secrets", "Secret scan of the tree (secretlint)", ["pnpm", "secrets:scan"]),
    ...(history.step ? [history.step] : []),
    ...local.steps,
    step("typecheck", "Workspace typecheck", [
      "pnpm",
      "turbo",
      "run",
      "typecheck",
      "--concurrency=2",
    ]),
    {
      id: "merge/legal",
      job: "merge",
      name: "Web legal tests (docs/data-sources.md against the sources page)",
      script: [
        "pnpm --filter @gerlines/i18n run compile",
        "pnpm --filter @gerlines/web exec vitest run src/legal --maxWorkers=2",
        "",
      ].join("\n"),
    },
  ];
}

function mergePlan(ctx) {
  const history = historyScan(ctx);
  const local = localSteps(ctx);
  const steps = mergeSteps(ctx, history, local);
  return {
    jobs: [{ job: "merge", wanted: true, steps: steps.length }],
    steps,
    skipped: [history.skipped, ...local.skipped].filter(Boolean),
  };
}

export function plan(mode, ctx) {
  if (!MODES.includes(mode)) throw new Error(`unknown mode ${mode}; one of ${MODES.join(", ")}`);
  const built =
    mode === "merge" ? mergePlan(ctx) : mode === "e2e" ? e2ePlan(ctx) : areaPlan(mode, ctx);
  const pytest = pytestDeselectArgs(quarantineFor(ctx, "pytest"));
  if (pytest.length > 0) {
    for (const step of built.steps) {
      step.env = { ...step.env, PYTEST_ADDOPTS: command(pytest) };
    }
  }
  return { mode, ...built, quarantined: ctx.quarantine };
}

export const needsDatabase = (step) => step.job === DATABASE_JOB || step.database === true;

function quarantineLines(built) {
  return (built.quarantined ?? []).map(
    (entry) =>
      `quarantined, not run: ${entry.name} (${entry.file}), expires on ${entry.expires}, task ${entry.task}\n`,
  );
}

export function context(root, { mode, base: explicitBase, changed, env = process.env, tmp } = {}) {
  const workflow = readWorkflow(root);
  const ctx = {
    root,
    env,
    workflow,
    quarantine: loadQuarantine(root),
    tmp: tmp ?? mkdtempSync(join(tmpdir(), "gerlines-check-")),
    changed: [],
    areas: {},
    reasons: {},
    database: mode === "full" ? databaseEnv(root, env) : {},
  };
  if (mode === "quick") {
    const base = changed ? undefined : resolveBase(root, explicitBase ?? env.CHECK_BASE);
    ctx.base = base;
    ctx.changed = changed ?? (base ? changedFiles(root, base.sha) : []);
    const found = ciAreas(workflow, ctx.changed, { mode: changed || base ? "diff" : "all" });
    ctx.areas = found.areas;
    ctx.reasons = found.reasons;
  }
  return ctx;
}

export function describeStep(step) {
  const prefix = Object.entries(step.shownEnv ?? {})
    .map(([key, value]) => `${key}=${shellQuote(String(value))} `)
    .join("");
  const text = step.argv ? command(step.argv) : (step.script ?? "").trim().replace(/\n/g, "; ");
  return `${prefix}${text}`;
}

export function executeStep(step, ctx) {
  const env = stepEnv(step, ctx);
  const argv = step.argv ?? ["bash", "--noprofile", "--norc", "-e", "-c", step.script ?? ""];
  return new Promise((done) => {
    const child = spawn(argv[0] ?? "", argv.slice(1), { cwd: ctx.root, env, stdio: "inherit" });
    ctx.running = child;
    child.on("error", () => done(127));
    child.on("exit", (code, signal) => {
      ctx.running = undefined;
      done(code ?? (signal ? signalExit(signal) : 1));
    });
  });
}

const load = () => loadavg()[0].toFixed(1);

export async function runPlan(
  built,
  { exec, write, keepGoing = false, now = Date.now, stopped = () => undefined },
) {
  const results = [];
  const total = built.steps.length;
  for (const [index, step] of built.steps.entries()) {
    write(`\n== check:${built.mode} [${index + 1}/${total}] ${step.job}: ${step.name}\n`);
    const started = now();
    const status = await exec(step);
    results.push({ step, status, seconds: (now() - started) / 1000 });
    const signal = stopped();
    if (signal) return { ok: false, results, failed: { index, step, status }, signal };
    if (status !== 0 && !keepGoing) {
      return { ok: false, results, failed: { index, step, status } };
    }
  }
  const failed = results.find((result) => result.status !== 0);
  return {
    ok: failed === undefined,
    results,
    failed: failed && { index: results.indexOf(failed), step: failed.step, status: failed.status },
  };
}

export function printPlan(built, ctx, write) {
  if (ctx.base)
    write(
      `base ${ctx.base.ref} (${ctx.base.sha.slice(0, 8)}), ${ctx.changed.length} changed files\n`,
    );
  for (const job of built.jobs) {
    const reason =
      job.area && ctx.reasons[job.area] ? ` (first file: ${ctx.reasons[job.area]})` : "";
    const what = job.deferred ? `not run here, run ${job.deferred}` : `${job.steps} steps`;
    write(`job ${job.job}: ${what}${reason}\n`);
  }
  for (const [index, step] of built.steps.entries()) {
    write(`  ${index + 1}. ${step.job}: ${step.name}\n     ${describeStep(step)}\n`);
  }
  for (const skip of built.skipped) {
    write(`  skipped ${skip.job}: ${skip.name} (${skip.reason})\n`);
    for (const line of skip.commands ?? []) write(`     ${line}\n`);
  }
  for (const line of quarantineLines(built)) write(line);
}

export function printSummary(built, outcome, startLoad, write) {
  write(
    `\n== check:${built.mode} summary (load average ${startLoad} at the start, ${load()} at the end, ${cpus().length} cores)\n`,
  );
  for (const result of outcome.results) {
    write(
      `${result.status === 0 ? "ok  " : "FAIL"} ${result.seconds.toFixed(1).padStart(6)} s  ${result.step.job}: ${result.step.name}\n`,
    );
  }
  for (const job of built.jobs.filter((entry) => entry.deferred)) {
    write(`not run here: ${job.job}, run ${job.deferred}\n`);
  }
  for (const skip of built.skipped) {
    write(`not run here: ${skip.job}: ${skip.name} (${skip.reason})\n`);
    for (const line of skip.commands ?? []) write(`  ${line}\n`);
  }
  for (const line of quarantineLines(built)) write(line);
  const seconds = outcome.results.reduce((sum, result) => sum + result.seconds, 0);
  write(`${outcome.results.length} of ${built.steps.length} steps in ${seconds.toFixed(1)} s\n`);
  if (outcome.signal) {
    const { index, step } = outcome.failed;
    write(
      `check:${built.mode} STOPPED by ${outcome.signal} during step ${index + 1} of ${built.steps.length}, ${step.job}: ${step.name}\n`,
    );
  } else if (outcome.failed) {
    const { index, step, status } = outcome.failed;
    write(
      `check:${built.mode} FAILED at step ${index + 1} of ${built.steps.length}, ${step.job}: ${step.name} (exit ${status})\nrerun it alone: ${describeStep(step)}\n`,
    );
  } else {
    const missing = built.skipped.filter((skip) => skip.commands?.length).map((skip) => skip.name);
    const without = missing.length > 0 ? ` without ${missing.join(", ")} (not run, see above)` : "";
    write(`check:${built.mode} passed${without}\n`);
  }
}

async function run(built, ctx, args, write) {
  const signals = { received: undefined };
  const stop = (signal) => {
    signals.received = signal;
    ctx.running?.kill(signal);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  let database;
  try {
    if (built.steps.some(needsDatabase)) {
      const log = (line) => write(`check:${built.mode}: ${line}\n`);
      database = await openThrowaway(ctx.root, ctx.env, { log });
      ctx.throwaway = { name: database.name, url: database.url };
    }
    const startLoad = load();
    const outcome = await runPlan(built, {
      exec: (step) => executeStep(step, ctx),
      write,
      keepGoing: args.includes("--keep-going"),
      stopped: () => signals.received,
    });
    printSummary(built, outcome, startLoad, write);
    if (outcome.signal) return signalExit(outcome.signal);
    return outcome.ok ? 0 : 1;
  } finally {
    await database?.close();
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

async function main(args) {
  const mode = args[0] ?? "";
  if (!MODES.includes(mode)) {
    process.stderr.write(
      "usage: node scripts/check.mjs <quick|full|e2e|merge> [--base <ref>] [--plan] [--keep-going]\n",
    );
    return 2;
  }
  const baseIndex = args.indexOf("--base");
  const root = repoRoot();
  const write = (text) => process.stdout.write(text);
  let tmp;
  try {
    tmp = mkdtempSync(join(tmpdir(), "gerlines-check-"));
    const base = baseIndex >= 0 ? args[baseIndex + 1] : undefined;
    const ctx = context(root, { mode, base, tmp });
    const built = plan(mode, ctx);
    printPlan(built, ctx, write);
    if (args.includes("--plan")) return 0;
    return await run(built, ctx, args, write);
  } catch (error) {
    if (!(error instanceof CheckUsageError)) throw error;
    process.stderr.write(`check:${mode}: ${error.message}\n`);
    return 2;
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
