#!/usr/bin/env node
// Fails when a test file of a workspace package reads a tracked file that the package's turbo `test` inputs do not
// cover, so a change to that file would replay a cached green result. Also fails when a test reads a README.md file
// (TypeScript tests, integration tests included, and the Python tests under pipelines/), because the CI gate does not
// start the typescript and db jobs for README changes. And fails when a Python test names a tracked file (a repository
// path, or a folder of tracked files) that the CI area map does not send to the job running that test (rail-graph for
// pipelines/rail_graph, python for the rest), so a change to that file would leave the test unrun.
// Usage: node scripts/check-turbo-inputs.mjs [--root <dir>] [--list]
//
// What it sees: string literals in test files (`*.test.*` and files under a `test/` folder) that are either relative
// paths ("../x", "./x", resolved against the file's folder, as `new URL(..., import.meta.url)` and
// `resolve(import.meta.dirname, ...)` do) or repository paths ("docs/KEYS.md", ".env.example") of tracked files.
// A literal naming a folder counts as reading every tracked file in it (the file name is chosen later), but not as
// reading its README.md; a file reached only through such a folder literal and excluded by a negated input (for
// example `!$TURBO_ROOT$/apps/web/vite/*.test.ts`) counts as left out on purpose.
// `*.integration.test.*` files are left out of the input check (every package's `test` script excludes them and the CI
// db job runs them without the turbo cache) but not out of the README check. In Python tests any string literal that
// names a README fails.
// A `../` literal that resolves to no tracked file or folder fails too (a path meant relative to the working
// directory, as `resolve(process.cwd(), "../x")` reads it, points elsewhere from the test's folder and would be
// skipped without a word), unless UNRESOLVED_RELATIVE_ALLOWED names it with a reason; an entry that no longer
// matches fails as well.
// What it cannot see: paths built from variables or template literals with `${}`, folder listings, bare file names
// without a folder, reads made by helpers outside test files, and the inputs of tasks other than `test` (typecheck
// follows relative imports across packages too). Those need a turbo input by hand.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ciAreas, readWorkflow } from "./ci-workflow.mjs";

const WORKSPACE_PARENTS = ["apps", "packages", "services", "tools", "spikes"];
const TEST_FILE = /(?:\.test\.(?:ts|tsx|mts|mjs|js)$)|(?:^|\/)test\/[^/]+\.(?:ts|tsx|mts|mjs|js)$/;
const UNCACHED_TEST = /\.integration\.test\.[a-z]+$/;
const PYTHON_TEST = /^pipelines\/.*\/(?:tests\/.*\.py|conftest\.py)$/;
const README = /(?:^|\/)README\.md$/;

export const BARE_README_ALLOWED = [
  {
    file: "packages/db/src/migrations.test.ts",
    reason: "a file name inside a temporary migrations folder the test writes",
  },
];

const GENERATED =
  "the git-ignored build output of tools/trainforge, read only when present (the test skips without it)";
const NOT_A_READ = "a path handed to the code under test, not a file the test reads";

export const UNRESOLVED_RELATIVE_ALLOWED = [
  {
    file: "apps/api/src/photos/photos.test.ts",
    literal: "../db-403/db-403-p1-960.jpg",
    reason: NOT_A_READ,
  },
  { file: "apps/api/src/photos/photos.test.ts", literal: "../../etc", reason: NOT_A_READ },
  {
    file: "apps/api/src/search/openapi.test.ts",
    literal: "../br-411-front-330-0123456789ab.jpg",
    reason: NOT_A_READ,
  },
  { file: "apps/api/src/trains/routes.test.ts", literal: "../../etc/passwd", reason: NOT_A_READ },
  { file: "apps/api/src/weather/mosmix-client.test.ts", literal: "../x", reason: NOT_A_READ },
  {
    file: "apps/web/src/cars/car-paint.test.ts",
    literal: "../../../../tools/trainforge/dist/",
    reason: GENERATED,
  },
  {
    file: "apps/web/src/cars/glb.test.ts",
    literal: "../../../../tools/trainforge/dist/models/generic-hsr/end.lod2.glb",
    reason: GENERATED,
  },
  {
    file: "apps/web/src/cars/identical-bodies.test.ts",
    literal: "../../../../tools/trainforge/dist/manifest.json",
    reason: GENERATED,
  },
  {
    file: "apps/web/src/legal/pages.test.tsx",
    literal: "../../../../packages/i18n/src/paraglide/runtime.js",
    reason:
      "the compiled messages, made by the @gerlines/i18n compile task the web tests depend on",
  },
  { file: "apps/web/src/lines/address.test.ts", literal: "../etc", reason: NOT_A_READ },
  { file: "apps/web/src/live/playback/window-index.test.ts", literal: "../x", reason: NOT_A_READ },
  { file: "apps/web/src/map/land-focus.test.ts", literal: "../../etc", reason: NOT_A_READ },
  { file: "apps/web/src/map/style/build-style.test.ts", literal: "../../x", reason: NOT_A_READ },
  { file: "apps/web/src/state/store.test.ts", literal: "../x", reason: NOT_A_READ },
  {
    file: "packages/db/src/schema.integration.test.ts",
    literal: "../escape.seg.zst",
    reason: NOT_A_READ,
  },
  {
    file: "packages/i18n/src/locale.test.ts",
    literal: "../../apps/web/index.html",
    reason:
      "resolved against the package folder (process.cwd()), so it reads apps/web/index.html, which packages/i18n/turbo.json lists",
  },
  { file: "services/ingest/src/realtime/args.test.ts", literal: "../etc", reason: NOT_A_READ },
  { file: "services/live/src/playback/cache.test.ts", literal: "../../etc", reason: NOT_A_READ },
  { file: "services/live/src/playback/cache.test.ts", literal: "../../tmp", reason: NOT_A_READ },
  {
    file: "services/live/src/playback/cache.test.ts",
    literal: "../index.json",
    reason: NOT_A_READ,
  },
  { file: "services/live/src/playback/cache.test.ts", literal: "../w", reason: NOT_A_READ },
  {
    file: "spikes/sp-4-render/tools/results-sink.test.ts",
    literal: "../node_modules/.cache",
    reason: "a cache folder the spike's sink writes, not tracked",
  },
  {
    file: "spikes/sp-4-render/tools/results-sink.test.ts",
    literal: "../x.ndjson",
    reason: NOT_A_READ,
  },
];

export function globToRegExp(glob) {
  let source = "";
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === "*" && glob[index + 1] === "*") {
      if (glob[index + 2] === "/") {
        source += "(?:.*/)?";
        index += 2;
      } else {
        source += ".*";
        index += 1;
      }
    } else if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`);
}

export function stringLiterals(text) {
  const literals = [];
  for (const match of text.matchAll(/(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) {
    const value = match[2] ?? "";
    if (!value.includes("${")) literals.push(value);
  }
  return literals;
}

function inputPatterns(inputs, packageDir) {
  const include = [];
  const exclude = [];
  let packageDefault = false;
  for (const raw of inputs) {
    const negated = raw.startsWith("!");
    const input = negated ? raw.slice(1) : raw;
    if (input === "$TURBO_DEFAULT$") {
      packageDefault = true;
      continue;
    }
    const rooted = input.startsWith("$TURBO_ROOT$/");
    const glob = rooted ? input.slice("$TURBO_ROOT$/".length) : `${packageDir}/${input}`;
    (negated ? exclude : include).push({ input: raw, regexp: globToRegExp(glob) });
  }
  return { include, exclude, packageDefault };
}

export function effectiveTestTask(rootTurbo, packageTurbo) {
  const rootTest = rootTurbo.tasks?.test ?? {};
  const packageTest = packageTurbo?.tasks?.test ?? {};
  const rootInputs = rootTest.inputs ?? ["$TURBO_DEFAULT$"];
  const inputs = packageTest.inputs
    ? packageTest.inputs.flatMap((input) => (input === "$TURBO_EXTENDS$" ? rootInputs : [input]))
    : rootInputs;
  return { inputs, dependsOn: packageTest.dependsOn ?? rootTest.dependsOn ?? [] };
}

export function coverage(target, pkg, task, workspace) {
  const owner = workspace.find((other) => target.startsWith(`${other.dir}/`));
  if (owner && owner.dir !== pkg.dir) {
    if (task.dependsOn.includes("transit") && closure(pkg.name, workspace).has(owner.name)) {
      return `transit: ${owner.name}`;
    }
  }
  const { include, exclude, packageDefault } = inputPatterns(task.inputs, pkg.dir);
  const excluded = exclude.find((pattern) => pattern.regexp.test(target));
  if (excluded) return undefined;
  if (packageDefault && owner?.dir === pkg.dir) return "$TURBO_DEFAULT$";
  return include.find((pattern) => pattern.regexp.test(target))?.input;
}

export function exclusion(target, pkg, task) {
  return inputPatterns(task.inputs, pkg.dir).exclude.find((pattern) => pattern.regexp.test(target))
    ?.input;
}

export function closure(name, workspace, seen = new Set()) {
  if (seen.has(name)) return seen;
  seen.add(name);
  for (const dep of workspace.find((pkg) => pkg.name === name)?.deps ?? [])
    closure(dep, workspace, seen);
  return seen;
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

export function loadWorkspace(root, tracked) {
  const dirs = new Set();
  for (const file of tracked) {
    const parts = file.split("/");
    if (parts.length === 3 && parts[2] === "package.json" && WORKSPACE_PARENTS.includes(parts[0])) {
      dirs.add(`${parts[0]}/${parts[1]}`);
    }
  }
  return [...dirs].sort().map((dir) => {
    const manifest = readJson(join(root, dir, "package.json")) ?? {};
    const deps = Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })
      .filter(([, version]) => String(version).startsWith("workspace:"))
      .map(([dep]) => dep);
    return {
      dir,
      name: manifest.name ?? dir,
      deps,
      turbo: readJson(join(root, dir, "turbo.json")),
    };
  });
}

function trackedTargets(target, trackedSet, trackedList) {
  if (trackedSet.has(target)) return [target];
  const prefix = `${target.replace(/\/$/, "")}/`;
  return trackedList.filter((file) => file.startsWith(prefix));
}

function literalTarget(literal, file) {
  if (literal.startsWith("../") || literal.startsWith("./")) {
    return normalize(join(dirname(file), literal)).replace(/\/$/, "");
  }
  const repositoryPath =
    (literal.includes("/") || literal.startsWith(".")) &&
    !literal.startsWith("/") &&
    !literal.includes(":") &&
    !/\s/.test(literal);
  return repositoryPath ? normalize(literal).replace(/\/$/, "") : undefined;
}

const containsPackage = (target, pkgDir) =>
  target === "." || pkgDir === target || pkgDir.startsWith(`${target}/`);

function resolveLiteral(literal, { file, pkgDir, trackedSet, trackedList }) {
  const target = literalTarget(literal, file);
  if (target === undefined) return { bareReadme: literal === "README.md" };
  const relative = literal.startsWith("../");
  if (target.startsWith("..")) return { unresolved: relative };
  if (containsPackage(target, pkgDir)) return {};
  const paths = trackedTargets(target, trackedSet, trackedList);
  const folder = !trackedSet.has(target);
  return {
    unresolved: paths.length === 0 && relative,
    reads: paths.map((path) => ({ path, folder })),
  };
}

export function findReads({ file, text, pkgDir, trackedSet, trackedList }) {
  const reads = [];
  const bareReadmes = [];
  const unresolved = new Set();
  for (const literal of stringLiterals(text)) {
    const found = resolveLiteral(literal, { file, pkgDir, trackedSet, trackedList });
    if (found.bareReadme) bareReadmes.push(literal);
    if (found.unresolved) unresolved.add(literal);
    for (const read of found.reads ?? []) reads.push({ literal, ...read });
  }
  return { reads, bareReadmes, unresolved: [...unresolved] };
}

export function unresolvedProblems(found, allowed = UNRESOLVED_RELATIVE_ALLOWED) {
  const problems = [];
  const key = (entry) => `${entry.file}\0${entry.literal}`;
  const allowedKeys = new Set(allowed.map(key));
  const foundKeys = new Set(found.map(key));
  for (const entry of found) {
    if (!allowedKeys.has(key(entry))) {
      problems.push(
        `${entry.file} names "${entry.literal}", which resolves from the test's folder to no tracked file; a path meant relative to the working directory needs a repository path, or list it in UNRESOLVED_RELATIVE_ALLOWED with a reason`,
      );
    }
  }
  for (const entry of allowed) {
    if (!foundKeys.has(key(entry))) {
      problems.push(
        `UNRESOLVED_RELATIVE_ALLOWED names "${entry.literal}" in ${entry.file}, which no longer appears there; remove the entry`,
      );
    }
  }
  return problems;
}

function readmeProblems(file, reads, bareReadmes) {
  const problems = [];
  if (bareReadmes.length > 0 && !BARE_README_ALLOWED.some((allowed) => allowed.file === file)) {
    problems.push(
      `${file} names a bare README.md; give it a path or list it in BARE_README_ALLOWED`,
    );
  }
  for (const { path, folder } of reads) {
    if (README.test(path) && !folder) {
      problems.push(
        `${file} reads ${path}; the CI gate skips README.md changes for typescript and db`,
      );
    }
  }
  return problems;
}

function checkFile({ file, text, pkg, task, workspace, trackedSet, trackedList }) {
  const rows = [];
  const { reads, bareReadmes, unresolved } = findReads({
    file,
    text,
    pkgDir: pkg.dir,
    trackedSet,
    trackedList,
  });
  const problems = readmeProblems(file, reads, bareReadmes);
  const relative = unresolved.map((literal) => ({ file, literal }));
  if (UNCACHED_TEST.test(file)) return { rows, problems, unresolved: relative };
  for (const path of new Set(reads.map((read) => read.path))) {
    const listedOnly = reads.every((read) => read.path !== path || read.folder);
    const leftOut = listedOnly ? exclusion(path, pkg, task) : undefined;
    const covered = coverage(path, pkg, task, workspace) ?? (leftOut && `left out: ${leftOut}`);
    if (!path.startsWith(`${pkg.dir}/`))
      rows.push({ reader: file, path, covered: covered ?? "NOT COVERED" });
    if (!covered) problems.push(`${file} reads ${path}, which no test input of ${pkg.name} covers`);
  }
  return { rows, problems, unresolved: relative };
}

function testFiles(pkg, trackedList) {
  return trackedList.filter(
    (file) => file.startsWith(`${pkg.dir}/`) && TEST_FILE.test(file.slice(pkg.dir.length + 1)),
  );
}

export function pythonReadmeProblems(files) {
  const problems = [];
  for (const { file, text } of files) {
    if (stringLiterals(text).some((literal) => literal.includes("README"))) {
      problems.push(`${file} names a README; the CI gate skips README.md changes for the db job`);
    }
  }
  return problems;
}

export const pythonTestArea = (file) =>
  file.startsWith("pipelines/rail_graph/") ? "rail_graph" : "python";

export function pythonReads(files, trackedSet, trackedList) {
  const reads = [];
  for (const { file, text } of files) {
    const paths = new Set();
    for (const literal of stringLiterals(text)) {
      if (literal.startsWith(".") || /\s/.test(literal)) continue;
      const target = literalTarget(literal, file);
      if (target === undefined) continue;
      for (const path of trackedTargets(target, trackedSet, trackedList)) paths.add(path);
    }
    for (const path of paths) reads.push({ file, path, area: pythonTestArea(file) });
  }
  return reads;
}

export function pythonAreaProblems(reads, areasOf) {
  const known = new Map();
  const problems = [];
  for (const { file, path, area } of reads) {
    if (!known.has(path)) known.set(path, areasOf(path));
    if (!known.get(path)[area]) {
      problems.push(
        `${file} reads ${path}, which the CI area map does not send to the ${area} job; add it to AREA_${area.toUpperCase()} of .github/workflows/ci.yml`,
      );
    }
  }
  return problems;
}

export function check(
  root,
  {
    allowed = UNRESOLVED_RELATIVE_ALLOWED,
    areasOf = (path) => ciAreas(readWorkflow(root), [path]).areas,
  } = {},
) {
  const trackedList = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  const trackedSet = new Set(trackedList);
  const workspace = loadWorkspace(root, trackedList);
  const rootTurbo = readJson(join(root, "turbo.json")) ?? {};
  const rows = [];
  const problems = [];
  const unresolved = [];
  for (const pkg of workspace) {
    const task = effectiveTestTask(rootTurbo, pkg.turbo);
    for (const file of testFiles(pkg, trackedList)) {
      const text = readFileSync(join(root, file), "utf8");
      const result = checkFile({ file, text, pkg, task, workspace, trackedSet, trackedList });
      rows.push(...result.rows);
      problems.push(...result.problems);
      unresolved.push(...result.unresolved);
    }
  }
  problems.push(...unresolvedProblems(unresolved, allowed));
  const pythonTests = trackedList
    .filter((file) => PYTHON_TEST.test(file))
    .map((file) => ({ file, text: readFileSync(join(root, file), "utf8") }));
  problems.push(...pythonReadmeProblems(pythonTests));
  problems.push(...pythonAreaProblems(pythonReads(pythonTests, trackedSet, trackedList), areasOf));
  return { rows, problems, unresolved };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const rootIndex = args.indexOf("--root");
  const root = resolve(
    rootIndex >= 0 ? args[rootIndex + 1] : join(dirname(fileURLToPath(import.meta.url)), ".."),
  );
  const { rows, problems, unresolved } = check(root);
  if (args.includes("--list")) {
    for (const row of rows) process.stdout.write(`${row.reader}\t${row.path}\t${row.covered}\n`);
  }
  if (problems.length > 0) {
    process.stderr.write(`${problems.join("\n")}\n`);
    process.exit(1);
  }
  process.stdout.write(
    `turbo inputs: ${rows.length} reads outside their package, all covered; no test reads a README.md; every file a Python test names starts its job; ${unresolved.length} ../ literals that match no tracked file, all listed with a reason\n`,
  );
}
