#!/usr/bin/env node
// Fails when the Playwright container of the CI workflow and the @playwright/test of the pnpm catalog (and the runner
// the lockfile resolves) name different versions: the container ships only the browsers of its own release, so a
// runner moved without the image fails every end-to-end test at browser launch.
// Usage: node scripts/check-playwright-image.mjs [repository root]
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const IMAGE = "mcr.microsoft.com/playwright";
const PACKAGES = ["@playwright/test", "playwright-core", "playwright"];

export function catalogVersion(workspace) {
  return /^ {2}["']?@playwright\/test["']?:\s*["']?([^\s"'#]+)/m.exec(workspace)?.[1];
}

export function imageTags(workflow) {
  return workflow.split("\n").flatMap((text, index) => {
    const match = /mcr\.microsoft\.com\/playwright:v([^\s@-]+)/.exec(text);
    return match?.[1] && /^\s*image:/.test(text) ? [{ tag: match[1], line: index + 1 }] : [];
  });
}

export function lockedVersions(lockfile) {
  return lockfile.split("\n").flatMap((text) => {
    const match = /^ {2}'?(@playwright\/test|playwright-core|playwright)@([^'():\s]+)'?:\s*$/.exec(
      text,
    );
    return match?.[1] && match[2] ? [{ name: match[1], version: match[2] }] : [];
  });
}

export function playwrightProblems({ workspace, workflow, lockfile }) {
  const pinned = catalogVersion(workspace);
  if (!pinned) return ["pnpm-workspace.yaml: no @playwright/test in the catalog"];
  const tags = imageTags(workflow);
  const locked = lockedVersions(lockfile);
  const problems = [];
  if (tags.length === 0) problems.push(`.github/workflows/ci.yml: no ${IMAGE} image`);
  for (const { tag, line } of tags) {
    if (tag !== pinned)
      problems.push(
        `.github/workflows/ci.yml:${line} runs ${IMAGE}:v${tag} but the catalog pins @playwright/test ${pinned}`,
      );
  }
  if (locked.length === 0)
    problems.push(`pnpm-lock.yaml: no ${PACKAGES.join(", ").replace(/, (?=[^,]*$)/, " or ")}`);
  for (const { name, version } of locked) {
    if (version !== pinned)
      problems.push(
        `pnpm-lock.yaml resolves ${name} ${version} but the catalog pins @playwright/test ${pinned}`,
      );
  }
  return [...new Set(problems)];
}

function main(root) {
  const read = (path) => readFileSync(join(root, path), "utf8");
  const problems = playwrightProblems({
    workspace: read("pnpm-workspace.yaml"),
    workflow: read(".github/workflows/ci.yml"),
    lockfile: read("pnpm-lock.yaml"),
  });
  for (const problem of problems) process.stderr.write(`${problem}\n`);
  if (problems.length > 0) {
    process.stderr.write(
      `Move the image tag and digest in ci.yml together with the catalog version (docker buildx imagetools inspect ${IMAGE}:v<version>-noble).\n`,
    );
    process.exit(1);
  }
  process.stdout.write(
    `${IMAGE} and @playwright/test agree on ${catalogVersion(read("pnpm-workspace.yaml"))}\n`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(resolve(process.argv[2] ?? join(fileURLToPath(import.meta.url), "../..")));
}
