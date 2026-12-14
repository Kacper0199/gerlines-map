import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  combined,
  composeServiceBlock,
  EXPECTED_DOCKERIGNORE,
  excludedFromContext,
  expectedValue,
} from "./recorder-image-inputs.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("mirrors the context rules of the recorder's Dockerfile.dockerignore", () => {
  assert.equal(read("services/ingest/Dockerfile.dockerignore").trim(), EXPECTED_DOCKERIGNORE);
  assert.match(read("infra/compose.yaml"), /dockerfile: services\/ingest\/Dockerfile\n/);
});

test("leaves tests, dependencies and build output out of the context, and keeps the sources", () => {
  for (const path of [
    "services/ingest/test/fixtures/a.pb",
    "services/ingest/src/clock.test.ts",
    "packages/db/src/rollups.integration.test.ts",
    "services/ingest/node_modules/x/index.js",
    "services/ingest/dist/recorder.mjs",
    "packages/schema/.turbo/turbo-build.log",
  ]) {
    assert.equal(excludedFromContext(path), true, path);
  }
  for (const path of [
    "services/ingest/src/clock.ts",
    "services/ingest/Dockerfile",
    "packages/db/migrations/0105_notice_cause_deny.up.sql",
    "packages/db/README.md",
    "services/ingest/testing.ts",
  ]) {
    assert.equal(excludedFromContext(path), false, path);
  }
});

test("takes the recorder service block of the compose file and nothing after it", () => {
  const block = composeServiceBlock(read("infra/compose.yaml"), "recorder");
  const lines = block.trimEnd().split("\n");
  assert.equal(lines[0], "  recorder:");
  assert.ok(lines.includes("      dockerfile: services/ingest/Dockerfile"));
  assert.ok(lines.includes("    mem_limit: 1g"));
  assert.ok(lines.slice(1).every((line) => line === "" || line.startsWith("    ")));
  const text =
    "services:\n  a:\n    image: x\n  recorder:\n    image: y\n\n  b:\n    image: z\nvolumes:\n";
  assert.equal(composeServiceBlock(text, "recorder"), "  recorder:\n    image: y\n");
  assert.throws(() => composeServiceBlock(text, "nope"), /no service nope/);
});

test("reads the accepted value from a sha256 or from the file a previous run wrote", () => {
  const value = "0123456789abcdef".repeat(4);
  assert.equal(expectedValue(value), value);
  const folder = mkdtempSync(join(tmpdir(), "recorder-image-inputs-test-"));
  try {
    const file = join(folder, "accepted.txt");
    writeFileSync(file, `${value}  recorder image inputs of the accepted commit\n`);
    assert.equal(expectedValue(file), value);
    writeFileSync(file, "not a value\n");
    assert.throws(() => expectedValue(file), /holds no sha256/);
    assert.throws(
      () => expectedValue(join(folder, "missing.txt")),
      /neither a sha256 nor a readable file/,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("combines the inputs in path order, so the order they were read in does not matter", () => {
  const a = { path: "a", sha256: "0".repeat(64) };
  const b = { path: "b", sha256: "1".repeat(64) };
  assert.equal(combined([a, b]), combined([b, a]));
  assert.notEqual(combined([a, b]), combined([a, { ...b, sha256: a.sha256 }]));
  assert.notEqual(combined([a, b]), combined([a, { ...b, path: "c" }]));
});
