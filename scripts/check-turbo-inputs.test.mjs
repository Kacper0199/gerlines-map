import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  check,
  coverage,
  effectiveTestTask,
  findReads,
  globToRegExp,
  pythonAreaProblems,
  pythonReadmeProblems,
  pythonReads,
  stringLiterals,
  UNRESOLVED_RELATIVE_ALLOWED,
} from "./check-turbo-inputs.mjs";

const none = { allowed: [] };

describe("pythonReadmeProblems", () => {
  it("flags a Python test that names a README and passes one that does not", () => {
    assert.deepEqual(
      pythonReadmeProblems([{ file: "pipelines/a/tests/test_x.py", text: 'ROOT / "x.yaml"' }]),
      [],
    );
    assert.equal(
      pythonReadmeProblems([{ file: "pipelines/a/tests/test_x.py", text: 'ROOT / "README.md"' }])
        .length,
      1,
    );
  });
});

describe("pythonReads and pythonAreaProblems", () => {
  const tracked = [
    "packages/schema/src/signals/persons.ts",
    "catalog/a.yaml",
    "catalog/b.yaml",
    "services/router/scripts/serve.sh",
  ];
  const reads = (file, text) => pythonReads([{ file, text }], new Set(tracked), tracked);

  it("names the tracked files and folders a Python test names, with the job that runs it", () => {
    assert.deepEqual(
      reads(
        "pipelines/predict/tests/test_x.py",
        'ROOT / "packages/schema/src/signals/persons.ts"\nROOT / "catalog/"\n"not/tracked.ts"\n"./x/y"\n"""services/router/scripts/serve.sh refuses"""',
      ),
      [
        {
          file: "pipelines/predict/tests/test_x.py",
          path: "packages/schema/src/signals/persons.ts",
          area: "python",
        },
        { file: "pipelines/predict/tests/test_x.py", path: "catalog/a.yaml", area: "python" },
        { file: "pipelines/predict/tests/test_x.py", path: "catalog/b.yaml", area: "python" },
      ],
    );
    assert.equal(
      reads("pipelines/rail_graph/tests/test_y.py", '"services/router/scripts/serve.sh"')[0]?.area,
      "rail_graph",
    );
  });

  it("flags a file whose change would not start the job of the test that reads it", () => {
    const found = reads(
      "pipelines/predict/tests/test_x.py",
      '"packages/schema/src/signals/persons.ts" "catalog/a.yaml"',
    );
    const asked = [];
    const areasOf = (path) => {
      asked.push(path);
      return { python: path.startsWith("catalog/"), rail_graph: false };
    };
    const problems = pythonAreaProblems([...found, ...found], areasOf);
    assert.equal(problems.length, 2);
    assert.match(problems[0] ?? "", /persons\.ts.*AREA_PYTHON/);
    assert.deepEqual(asked, ["packages/schema/src/signals/persons.ts", "catalog/a.yaml"]);
  });

  it("holds the real Python tests to the real area map", () => {
    const { problems } = check(join(dirname(fileURLToPath(import.meta.url)), ".."));
    assert.deepEqual(
      problems.filter((problem) => problem.includes("CI area map")),
      [],
    );
  });
});

describe("globToRegExp", () => {
  it("lets ** cross folders and * stay inside one", () => {
    assert.equal(globToRegExp("catalog/**").test("catalog/a/b.yaml"), true);
    assert.equal(globToRegExp("apps/*/package.json").test("apps/web/package.json"), true);
    assert.equal(globToRegExp("apps/*/package.json").test("apps/web/x/package.json"), false);
    assert.equal(globToRegExp("**/x.ts").test("x.ts"), true);
    assert.equal(globToRegExp("**/x.ts").test("a/b/x.ts"), true);
    assert.equal(globToRegExp("docs/data-sources.md").test("docs/data-sourcesXmd"), false);
  });
});

describe("stringLiterals", () => {
  it("keeps plain literals and drops templates with placeholders", () => {
    assert.deepEqual(stringLiterals(`a("../x.md"); b('y/z'); c(\`../\${p}\`); d(\`q/r\`)`), [
      "../x.md",
      "y/z",
      "q/r",
    ]);
  });
});

describe("effectiveTestTask", () => {
  const root = {
    tasks: { test: { dependsOn: ["transit"], inputs: ["$TURBO_DEFAULT$", "!README.md"] } },
  };
  it("expands $TURBO_EXTENDS$ and inherits dependsOn", () => {
    const task = effectiveTestTask(root, {
      tasks: { test: { inputs: ["$TURBO_EXTENDS$", "$TURBO_ROOT$/a.md"] } },
    });
    assert.deepEqual(task.inputs, ["$TURBO_DEFAULT$", "!README.md", "$TURBO_ROOT$/a.md"]);
    assert.deepEqual(task.dependsOn, ["transit"]);
  });
  it("uses the root inputs without a package config", () => {
    assert.deepEqual(effectiveTestTask(root, undefined).inputs, ["$TURBO_DEFAULT$", "!README.md"]);
  });
});

describe("coverage", () => {
  const workspace = [
    { dir: "apps/web", name: "@x/web", deps: ["@x/ui"] },
    { dir: "packages/ui", name: "@x/ui", deps: [] },
    { dir: "services/live", name: "@x/live", deps: [] },
  ];
  const web = workspace[0];
  const task = {
    dependsOn: ["transit"],
    inputs: ["$TURBO_DEFAULT$", "!README.md", "$TURBO_ROOT$/catalog/**"],
  };
  it("names the input or the dependency that covers a read", () => {
    assert.equal(coverage("packages/ui/src/a.css", web, task, workspace), "transit: @x/ui");
    assert.equal(coverage("catalog/v.yaml", web, task, workspace), "$TURBO_ROOT$/catalog/**");
    assert.equal(coverage("apps/web/src/a.ts", web, task, workspace), "$TURBO_DEFAULT$");
  });
  it("finds no cover for a non-dependency, a root file or an excluded file", () => {
    assert.equal(coverage("services/live/Dockerfile", web, task, workspace), undefined);
    assert.equal(coverage(".env.example", web, task, workspace), undefined);
    assert.equal(coverage("apps/web/README.md", web, task, workspace), undefined);
    assert.equal(
      coverage("packages/ui/src/a.css", web, { ...task, dependsOn: [] }, workspace),
      undefined,
    );
  });
});

describe("findReads", () => {
  const trackedList = [
    "docs/a.md",
    "catalog/v.yaml",
    "catalog/README.md",
    "apps/web/src/b.ts",
    ".env.example",
  ];
  const base = {
    file: "apps/web/src/x.test.ts",
    pkgDir: "apps/web",
    trackedSet: new Set(trackedList),
    trackedList,
  };
  it("resolves relative literals against the file and repository literals against the root", () => {
    const { reads } = findReads({
      ...base,
      text: `r("../../../docs/a.md"); r(".env.example"); r("./b.ts")`,
    });
    assert.deepEqual(
      reads.map((read) => read.path),
      ["docs/a.md", ".env.example", "apps/web/src/b.ts"],
    );
  });
  it("expands a folder literal and marks its files as read through a folder", () => {
    const { reads } = findReads({ ...base, text: `r("../../../catalog")` });
    assert.deepEqual(
      reads.map((read) => [read.path, read.folder]),
      [
        ["catalog/v.yaml", true],
        ["catalog/README.md", true],
      ],
    );
  });
  it("skips folders that contain the package and collects bare README names", () => {
    const { reads, bareReadmes } = findReads({ ...base, text: `r("../.."); r("README.md")` });
    assert.deepEqual(reads, []);
    assert.deepEqual(bareReadmes, ["README.md"]);
  });
});

describe("check on a repository", () => {
  function repo(files) {
    const root = mkdtempSync(join(tmpdir(), "turbo-inputs-"));
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["add", "-A"], { cwd: root });
    return root;
  }
  const base = {
    "turbo.json": JSON.stringify({
      tasks: { test: { dependsOn: ["transit"], inputs: ["$TURBO_DEFAULT$"] } },
    }),
    "docs/a.md": "x",
    "docs/README.md": "x",
    "packages/p/package.json": JSON.stringify({ name: "@x/p" }),
    "packages/p/src/a.test.ts": `readFileSync(new URL("../../../docs/a.md", import.meta.url))`,
  };

  it("fails while the read file is not an input, and passes once it is", () => {
    const missing = repo(base);
    const fixed = repo({
      ...base,
      "packages/p/turbo.json": JSON.stringify({
        tasks: { test: { inputs: ["$TURBO_EXTENDS$", "$TURBO_ROOT$/docs/a.md"] } },
      }),
    });
    try {
      assert.match(
        check(missing, none).problems.join("\n"),
        /reads docs\/a\.md, which no test input of @x\/p covers/,
      );
      assert.deepEqual(check(fixed, none).problems, []);
      assert.deepEqual(check(fixed, none).rows, [
        {
          reader: "packages/p/src/a.test.ts",
          path: "docs/a.md",
          covered: "$TURBO_ROOT$/docs/a.md",
        },
      ]);
    } finally {
      rmSync(missing, { recursive: true, force: true });
      rmSync(fixed, { recursive: true, force: true });
    }
  });

  it("leaves integration tests out of the input check but not out of the README check", () => {
    const root = repo({
      ...base,
      "packages/p/src/a.test.ts": "",
      "packages/p/src/b.integration.test.ts": `read(new URL("../../../docs/a.md", import.meta.url));
        read(new URL("../../../docs/README.md", import.meta.url))`,
    });
    try {
      const { problems } = check(root, none);
      assert.equal(problems.length, 1);
      assert.match(problems[0], /b\.integration\.test\.ts reads docs\/README\.md/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails when a test reads a README.md file", () => {
    const root = repo({
      ...base,
      "packages/p/src/a.test.ts": `readFileSync(new URL("../../../docs/README.md", import.meta.url))`,
      "packages/p/turbo.json": JSON.stringify({
        tasks: { test: { inputs: ["$TURBO_EXTENDS$", "$TURBO_ROOT$/docs/**"] } },
      }),
    });
    try {
      assert.match(
        check(root, none).problems.join("\n"),
        /reads docs\/README\.md; the CI gate skips README\.md changes/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("fails on a ../ literal meant relative to the working directory, and passes it once listed", () => {
    const root = repo({
      ...base,
      "biome.json": "{}",
      "packages/p/src/a.test.ts": `readFileSync(resolve(process.cwd(), "../../biome.json"))`,
    });
    const listed = [{ file: "packages/p/src/a.test.ts", literal: "../../biome.json", reason: "r" }];
    try {
      assert.deepEqual(check(root, none).unresolved, [
        { file: "packages/p/src/a.test.ts", literal: "../../biome.json" },
      ]);
      assert.match(
        check(root, none).problems.join("\n"),
        /names "\.\.\/\.\.\/biome\.json", which resolves from the test's folder to no tracked file/,
      );
      assert.deepEqual(check(root, { allowed: listed }).problems, []);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("lets a negated input leave out files reached only through a folder listing", () => {
    const files = {
      ...base,
      "web/vite/a.ts": "x",
      "web/vite/a.test.ts": "x",
      "packages/p/turbo.json": JSON.stringify({
        tasks: {
          test: {
            inputs: [
              "$TURBO_EXTENDS$",
              "$TURBO_ROOT$/docs/a.md",
              "$TURBO_ROOT$/web/vite/*.ts",
              "!$TURBO_ROOT$/web/vite/*.test.ts",
            ],
          },
        },
      }),
    };
    const listed = repo({
      ...files,
      "packages/p/src/b.test.ts": `readdir(new URL("../../../web/vite", import.meta.url))`,
    });
    const named = repo({
      ...files,
      "packages/p/src/b.test.ts": `read(new URL("../../../web/vite/a.test.ts", import.meta.url))`,
    });
    try {
      assert.deepEqual(check(listed, none).problems, []);
      assert.ok(
        check(listed, none).rows.some((row) => row.covered.startsWith("left out: !$TURBO_ROOT$")),
      );
      assert.match(
        check(named, none).problems.join("\n"),
        /reads web\/vite\/a\.test\.ts, which no test input/,
      );
    } finally {
      rmSync(listed, { recursive: true, force: true });
      rmSync(named, { recursive: true, force: true });
    }
  });

  it("fails on an allowed ../ literal that no longer appears", () => {
    const root = repo(base);
    const stale = [{ file: "packages/p/src/a.test.ts", literal: "../gone.json", reason: "r" }];
    try {
      assert.match(
        check(root, { allowed: stale }).problems.join("\n"),
        /names "\.\.\/gone\.json" in packages\/p\/src\/a\.test\.ts, which no longer appears there/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the ../ literals of this repository", () => {
  it("are all tracked files or listed with a reason, and every listed one still appears", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..");
    const { unresolved, problems } = check(root);
    assert.deepEqual(
      problems.filter((problem) => problem.includes("UNRESOLVED_RELATIVE_ALLOWED")),
      [],
    );
    assert.equal(unresolved.length, UNRESOLVED_RELATIVE_ALLOWED.length);
    for (const entry of UNRESOLVED_RELATIVE_ALLOWED) assert.ok(entry.reason.length > 10);
  });
});
