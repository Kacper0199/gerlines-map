#!/usr/bin/env node
// Prints one sha256 over what goes into the recorder image (services/ingest/Dockerfile, infra/compose.yaml service
// `recorder`), built the way the image builds it: the two bundles, the migration files, the Dockerfile, its context
// rules and the compose service block. Two trees whose image would be the same print the same value; a change to
// docs or tests leaves it as it is.
//
//   node infra/recorder-image-inputs.mjs                  the working tree, as `docker build` would see it
//   node infra/recorder-image-inputs.mjs --commit <rev>   a commit of this repository
//   add --verbose for one line per input, and --expect <sha256 or file> to compare with the accepted value:
//   exit 0 when equal, 1 when not (the file is one a previous run wrote, its first word the value)
//
// Needs pnpm 11 on PATH and the dependencies in pnpm's store (it installs with --offline, never from the network).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const CONTEXT_PATHS = [
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "packages/config",
  "packages/db",
  "packages/schema",
  "services/ingest",
];

/** The context rules this script mirrors; a different `Dockerfile.dockerignore` stops it instead of guessing. */
export const EXPECTED_DOCKERIGNORE = [
  "*",
  "!package.json",
  "!pnpm-lock.yaml",
  "!pnpm-workspace.yaml",
  "!packages/config/",
  "!packages/db/",
  "!packages/schema/",
  "!services/ingest/",
  "**/node_modules",
  "**/dist",
  "**/.turbo",
  "services/ingest/test",
  "**/*.test.ts",
].join("\n");

/** Whether `path` (relative, with `/`) is left out of the build context by the rules above. */
export function excludedFromContext(path) {
  const parts = path.split("/");
  if (parts.some((part) => part === "node_modules" || part === "dist" || part === ".turbo")) {
    return true;
  }
  return (
    path === "services/ingest/test" ||
    path.startsWith("services/ingest/test/") ||
    path.endsWith(".test.ts")
  );
}

/** The `recorder:` service of a compose file, from its line to the line before the next service. */
export function composeServiceBlock(text, service) {
  const lines = text.split("\n");
  const start = lines.indexOf(`  ${service}:`);
  if (start < 0) throw new Error(`infra/compose.yaml has no service ${service}`);
  let end = start + 1;
  while (
    end < lines.length &&
    !/^ {2}\S.*:$/.test(lines[end] ?? "") &&
    !/^\S/.test(lines[end] ?? "")
  ) {
    end += 1;
  }
  return `${lines.slice(start, end).join("\n").trimEnd()}\n`;
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function filesUnder(root, path) {
  const full = join(root, path);
  if (!existsSync(full)) return [];
  if (!statSync(full).isDirectory()) return [path];
  return readdirSync(full)
    .sort()
    .flatMap((name) => filesUnder(root, `${path}/${name}`));
}

function run(command, args, options) {
  return execFileSync(command, args, { stdio: ["pipe", "pipe", "pipe"], ...options });
}

function copyInto(repo, target, file) {
  mkdirSync(dirname(join(target, file)), { recursive: true });
  cpSync(join(repo, file), join(target, file));
}

function exportWorkingTree(repo, target) {
  for (const path of CONTEXT_PATHS) {
    for (const file of filesUnder(repo, path).filter((name) => !excludedFromContext(name))) {
      copyInto(repo, target, file);
    }
  }
  copyInto(repo, target, "infra/compose.yaml");
}

function exportCommit(repo, rev, target) {
  const present = run("git", [
    "-C",
    repo,
    "ls-tree",
    "--name-only",
    rev,
    "--",
    ...CONTEXT_PATHS,
    "infra/compose.yaml",
  ])
    .toString()
    .split("\n")
    .filter(Boolean);
  const archive = run("git", ["-C", repo, "archive", "--format=tar", rev, "--", ...present], {
    maxBuffer: 512 * 1024 * 1024,
  });
  run("tar", ["-x", "-C", target], { input: archive });
  for (const file of filesUnder(target, ".").map((name) => name.slice(2))) {
    if (file.startsWith("infra/")) continue;
    if (excludedFromContext(file)) rmSync(join(target, file), { force: true });
  }
}

/** The inputs of the image with their sha256, built in `tree`. */
export function imageInputs(tree) {
  const dockerignore = readFileSync(
    join(tree, "services/ingest/Dockerfile.dockerignore"),
    "utf8",
  ).trim();
  if (dockerignore !== EXPECTED_DOCKERIGNORE) {
    throw new Error(
      "services/ingest/Dockerfile.dockerignore changed: update infra/recorder-image-inputs.mjs first",
    );
  }
  run("pnpm", ["install", "--frozen-lockfile", "--offline", "--filter", "@gerlines/ingest..."], {
    cwd: tree,
    env: { ...process.env, CI: "1" },
  });
  run("pnpm", ["--filter", "@gerlines/ingest", "build"], { cwd: tree });
  const inputs = [
    "services/ingest/dist/recorder.mjs",
    "services/ingest/dist/realtime.mjs",
    "services/ingest/Dockerfile",
    "services/ingest/Dockerfile.dockerignore",
    ...filesUnder(tree, "packages/db/migrations"),
  ].map((path) => ({ path, sha256: sha256(readFileSync(join(tree, path))) }));
  const compose = composeServiceBlock(
    readFileSync(join(tree, "infra/compose.yaml"), "utf8"),
    "recorder",
  );
  inputs.push({ path: "infra/compose.yaml#services.recorder", sha256: sha256(compose) });
  return byPath(inputs);
}

const byPath = (inputs) =>
  [...inputs].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

/** The sha256 of the lines `<sha256>  <path>`, in path order. */
export function combined(inputs) {
  return sha256(
    byPath(inputs)
      .map((input) => `${input.sha256}  ${input.path}\n`)
      .join(""),
  );
}

const SHA256 = /^[0-9a-f]{64}$/;

/** The accepted value: a sha256 as given, or the first word of the file a previous run's output went to. */
export function expectedValue(arg) {
  if (SHA256.test(arg)) return arg;
  let text;
  try {
    text = readFileSync(arg, "utf8");
  } catch {
    throw new Error(`--expect ${arg} is neither a sha256 nor a readable file`);
  }
  const first = text.trim().split(/\s+/)[0] ?? "";
  if (!SHA256.test(first)) throw new Error(`--expect ${arg} holds no sha256`);
  return first;
}

function option(argv, name) {
  const at = argv.indexOf(name);
  if (at < 0) return null;
  const value = argv[at + 1];
  if (!value) throw new Error(`${name} needs a value`);
  return value;
}

function main(argv) {
  const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
  const rev = option(argv, "--commit");
  const expectArg = option(argv, "--expect");
  const expected = expectArg === null ? null : expectedValue(expectArg);
  const tree = mkdtempSync(join(tmpdir(), "recorder-image-inputs-"));
  try {
    let label = "working tree";
    if (rev) {
      label = run("git", ["-C", repo, "rev-parse", "--short=8", `${rev}^{commit}`])
        .toString()
        .trim();
      exportCommit(repo, rev, tree);
    } else {
      exportWorkingTree(repo, tree);
    }
    const inputs = imageInputs(tree);
    if (argv.includes("--verbose")) {
      for (const input of inputs) process.stdout.write(`${input.sha256}  ${input.path}\n`);
    }
    const value = combined(inputs);
    process.stdout.write(`${value}  recorder image inputs of ${label}\n`);
    if (expected !== null) {
      const same = value === expected;
      process.stdout.write(
        same ? "same as the accepted value\n" : `DIFFERENT from the accepted value ${expected}\n`,
      );
      if (!same) process.exitCode = 1;
    }
  } finally {
    rmSync(tree, { recursive: true, force: true });
  }
}

if (process.argv[1] && relative(process.argv[1], fileURLToPath(import.meta.url)) === "") {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    const detail = error?.stderr?.toString().trim();
    process.stderr.write(`recorder-image-inputs: ${error.message}${detail ? `\n${detail}` : ""}\n`);
    process.exitCode = 2;
  }
}
