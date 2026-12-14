import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { AREAS_STEP, readStep, readWorkflow, runStep } from "./ci-workflow.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const workflow = readWorkflow(root);
const diffStep = readStep(workflow, "changes", { id: "diff" });
const areasStep = readStep(workflow, "changes", { name: AREAS_STEP });

const GH = `#!/usr/bin/env bash
path="$2"
filter="$4"
case "$path" in
  */actions/workflows/ci.yml/runs*) file="$GH_STATE/runs.json" ;;
  */actions/runs/*/jobs*) id="\${path#*/actions/runs/}"; file="$GH_STATE/jobs-\${id%%/*}.json" ;;
  *) echo "unexpected $path" >&2; exit 1 ;;
esac
[ -f "$file" ] || { echo "HTTP 404" >&2; exit 1; }
jq -r "$filter" "$file"
`;

describe("the green base lookup of the changes job", () => {
  let dir;
  let repo;
  let state;
  let bin;
  const shas = {};

  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();

  function commit(name, file) {
    writeFileSync(join(repo, file), name);
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "-q", "-m", name);
    shas[name] = git("rev-parse", "HEAD");
  }

  function serve(runs) {
    const listed = runs.map(([id, sha, event = "push"]) => ({
      id,
      event,
      head_sha: sha,
      path: ".github/workflows/ci.yml",
    }));
    writeFileSync(join(state, "runs.json"), JSON.stringify({ workflow_runs: listed }));
    for (const [id] of runs) {
      const jobs = [{ name: "ci-ok", conclusion: "success" }];
      writeFileSync(join(state, `jobs-${id}.json`), JSON.stringify({ jobs }));
    }
  }

  function lookup(currentRun, env = {}) {
    const result = runStep(diffStep, {
      cwd: repo,
      env: {
        EVENT: "push",
        GH_TOKEN: "stand-in",
        GH_STATE: state,
        RUNNER_TEMP: state,
        GITHUB_SHA: shas.head,
        GITHUB_REPOSITORY: "owner/repo",
        GITHUB_RUN_ID: String(currentRun),
        PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
        ...env,
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.outputs;
  }

  const pullRequest = (env = {}) =>
    lookup(999, { EVENT: "pull_request", GITHUB_SHA: shas.merge, PR_BASE: shas.head, ...env });

  before(() => {
    assert.equal(spawnSync("jq", ["--version"]).status, 0, "the lookup test needs jq on PATH");
    dir = mkdtempSync(join(tmpdir(), "gerlines-lookup-"));
    repo = join(dir, "repo");
    state = join(dir, "state");
    bin = join(dir, "bin");
    for (const folder of [repo, state, bin]) mkdirSync(folder);
    writeFileSync(join(bin, "gh"), GH);
    chmodSync(join(bin, "gh"), 0o755);
    git("init", "-q", "-b", "main");
    commit("base", "a.txt");
    commit("head", "b.txt");
    git("checkout", "-q", "-b", "fork", shas.base);
    commit("fork", "c.txt");
    git("checkout", "-q", "--detach", shas.head);
    git("config", "user.name", "t");
    git("config", "user.email", "t@example.org");
    git("merge", "-q", "--no-ff", "-m", "merge", shas.fork);
    shas.merge = git("rev-parse", "HEAD");
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it("leaves the current run out, so a re-run of a green run diffs against the green parent", () => {
    serve([
      [777, shas.head],
      [500, shas.base],
    ]);
    const outputs = lookup(777);
    assert.equal(outputs.mode, "diff");
    assert.equal(outputs.base, shas.base);
  });

  it("still finds a green ci-ok of the same commit from another run", () => {
    serve([
      [778, shas.head],
      [500, shas.base],
    ]);
    assert.equal(lookup(999).mode, "tested");
  });

  it("compares a pull request with the tested commit of main it is merged into", () => {
    serve([
      [501, shas.head],
      [500, shas.base],
    ]);
    const outputs = pullRequest();
    assert.deepEqual([outputs.mode, outputs.base], ["diff", shas.head]);
    assert.equal(readFileSync(outputs.list, "utf8"), "c.txt\0");
  });

  it("goes back to the last tested commit when the pull request's own base is not green", () => {
    serve([[500, shas.base]]);
    const outputs = pullRequest();
    assert.deepEqual([outputs.mode, outputs.base], ["diff", shas.base]);
    assert.equal(readFileSync(outputs.list, "utf8"), "b.txt\0c.txt\0");
  });

  it("never takes a pull request run as proof that a commit is green", () => {
    serve([
      [501, shas.head, "pull_request"],
      [500, shas.base, "push"],
    ]);
    const pushed = lookup(999);
    assert.deepEqual([pushed.mode, pushed.base], ["diff", shas.base]);
    serve([[502, shas.fork, "pull_request"]]);
    assert.equal(lookup(999, { GITHUB_SHA: shas.fork }).mode, "all");
  });

  it("runs every area for a pull request it cannot place, for another event and without the API", () => {
    serve([
      [501, shas.head],
      [500, shas.base],
    ]);
    assert.equal(pullRequest({ GITHUB_SHA: shas.fork }).mode, "all", "no merge commit");
    assert.equal(pullRequest({ PR_BASE: "" }).mode, "all", "no base in the event");
    assert.equal(pullRequest({ PR_BASE: shas.fork }).mode, "all", "a base outside main");
    assert.equal(pullRequest({ PR_BASE: "0".repeat(40) }).mode, "all", "an unknown base");
    assert.equal(lookup(999, { EVENT: "merge_group" }).mode, "all");
    assert.equal(lookup(999, { EVENT: "workflow_dispatch" }).mode, "all");
    rmSync(join(state, "runs.json"));
    assert.equal(pullRequest().mode, "all", "the API fails");
  });

  it("says in the summary that the base is searched within the latest 100 green runs", () => {
    const list = join(dir, "changed");
    writeFileSync(list, "");
    const result = runStep(areasStep, {
      env: { MODE: "diff", BASE: shas.base, CHANGED_FILES: list },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.summary, /within the latest 100 green runs/);
    assert.match(diffStep.run ?? "", /per_page=100/);
  });
});

describe("what a pull request from a fork can reach", () => {
  const folder = join(root, ".github/workflows");
  const files = readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), "utf8")]);

  for (const [name, text] of files) {
    it(`${name} uses no privileged trigger, no secret and no write permission`, () => {
      assert.doesNotMatch(text, /^\s*(?:pull_request_target|workflow_run):/m);
      assert.doesNotMatch(text, /\$\{\{[^}]*\bsecrets\b/);
      assert.doesNotMatch(text, /^\s*secrets:/m);
      assert.match(text, /^permissions: \{\}$/m);
      assert.doesNotMatch(text, /^\s+[a-z-]+: write\b|write-all/m);
      const checkouts = text.match(/uses: actions\/checkout@/g)?.length ?? 0;
      assert.equal(text.match(/persist-credentials: false/g)?.length, checkouts);
    });
  }

  it("keeps one group per ref, so per pull request, and cancels older runs except on main", () => {
    assert.match(workflow, /^ {2}group: ci-\$\{\{ github\.ref \}\}$/m);
    assert.match(
      workflow,
      /^ {2}cancel-in-progress: \$\{\{ github\.ref != format\('refs\/heads\/\{0\}', github\.event\.repository\.default_branch\) \}\}$/m,
    );
  });
});
