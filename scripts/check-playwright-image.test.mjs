import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  catalogVersion,
  imageTags,
  lockedVersions,
  playwrightProblems,
} from "./check-playwright-image.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "scripts/check-playwright-image.mjs");
const DIGEST = `sha256:${"a".repeat(64)}`;

const workspace = (version) =>
  `packages:\n  - apps/*\n\ncatalog:\n  "@biomejs/biome": 2.6.4\n  "@playwright/test": ${version}\n  ai: 7.0.185\n`;
const workflow = (...tags) =>
  `jobs:\n${tags
    .map(
      (tag, index) =>
        `  e2e${index}:\n    container:\n      image: mcr.microsoft.com/playwright:v${tag}-noble@${DIGEST}\n`,
    )
    .join("")}`;
const lock = (test, runner = test, core = runner) =>
  [
    "packages:",
    "",
    `  '@playwright/test@${test}':`,
    "    resolution: {integrity: sha512-x}",
    "",
    `  playwright-core@${core}:`,
    "    resolution: {integrity: sha512-x}",
    "",
    `  playwright@${runner}:`,
    "    resolution: {integrity: sha512-x}",
    "",
    "  '@vitest/browser-playwright@5.1.0':",
    "    resolution: {integrity: sha512-x}",
    "",
  ].join("\n");

function repo({ catalog = "1.65.0", tags = ["1.65.0"], locked = lock("1.65.0") } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "gerlines-playwright-image-"));
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });
  writeFileSync(join(dir, "pnpm-workspace.yaml"), workspace(catalog));
  writeFileSync(join(dir, ".github/workflows/ci.yml"), workflow(...tags));
  writeFileSync(join(dir, "pnpm-lock.yaml"), locked);
  return dir;
}

const run = (dir) => spawnSync("node", [script, dir], { encoding: "utf8" });

describe("readers", () => {
  it("reads the catalog version, the image tags with their lines, and the locked runner versions", () => {
    assert.equal(catalogVersion(workspace("1.65.0")), "1.65.0");
    assert.deepEqual(imageTags(workflow("1.65.0", "1.64.1")), [
      { tag: "1.65.0", line: 4 },
      { tag: "1.64.1", line: 7 },
    ]);
    assert.deepEqual(lockedVersions(lock("1.65.2", "1.65.2", "1.65.0")), [
      { name: "@playwright/test", version: "1.65.2" },
      { name: "playwright-core", version: "1.65.0" },
      { name: "playwright", version: "1.65.2" },
    ]);
  });

  it("finds no catalog entry and no image where there is none", () => {
    assert.equal(catalogVersion("catalog:\n  ai: 7.0.185\n"), undefined);
    assert.deepEqual(imageTags("jobs:\n  test:\n    runs-on: ubuntu-24.04\n"), []);
  });
});

describe("playwrightProblems", () => {
  it("passes when the image, the catalog and the lockfile name one version", () => {
    assert.deepEqual(
      playwrightProblems({
        workspace: workspace("1.65.0"),
        workflow: workflow("1.65.0"),
        lockfile: lock("1.65.0"),
      }),
      [],
    );
  });

  it("names a catalog that moved off the container, as the grouped npm update did", () => {
    const problems = playwrightProblems({
      workspace: workspace("1.65.2"),
      workflow: workflow("1.65.0"),
      lockfile: lock("1.65.2"),
    });
    assert.equal(problems.length, 1);
    assert.match(
      problems[0],
      /ci\.yml:4 runs mcr\.microsoft\.com\/playwright:v1\.65\.0 but the catalog pins @playwright\/test 1\.65\.2/,
    );
  });

  it("names a lockfile that resolves another runner than the catalog", () => {
    const problems = playwrightProblems({
      workspace: workspace("1.65.0"),
      workflow: workflow("1.65.0"),
      lockfile: `${lock("1.65.0", "1.65.1", "1.65.0")}${lock("1.65.0", "1.65.1", "1.65.0").slice("packages:\n".length)}`,
    });
    assert.deepEqual(problems, [
      "pnpm-lock.yaml resolves playwright 1.65.1 but the catalog pins @playwright/test 1.65.0",
    ]);
  });

  it("fails without a catalog entry, without a container image, or without the locked runner", () => {
    assert.match(
      playwrightProblems({
        workspace: "catalog:\n",
        workflow: workflow("1.65.0"),
        lockfile: lock("1.65.0"),
      })[0],
      /no @playwright\/test in the catalog/,
    );
    assert.match(
      playwrightProblems({
        workspace: workspace("1.65.0"),
        workflow: "jobs:\n",
        lockfile: lock("1.65.0"),
      })[0],
      /no mcr\.microsoft\.com\/playwright image/,
    );
    assert.match(
      playwrightProblems({
        workspace: workspace("1.65.0"),
        workflow: workflow("1.65.0"),
        lockfile: "packages:\n",
      })[0],
      /no @playwright\/test, playwright-core or playwright/,
    );
  });
});

describe("the command", () => {
  it("exits 0 on a matching repository and 1 with the reason on a crafted mismatch", () => {
    const good = run(repo());
    assert.equal(good.status, 0, good.stderr);
    const bad = run(repo({ tags: ["1.65.0", "1.64.0"] }));
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /ci\.yml:7 runs mcr\.microsoft\.com\/playwright:v1\.64\.0/);
  });

  it("passes on this repository", () => {
    const result = run(root);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(
      readFileSync(join(root, ".github/workflows/ci.yml"), "utf8").includes(
        "mcr.microsoft.com/playwright:v",
      ),
    );
  });
});
