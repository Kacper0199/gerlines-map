import { readdir, readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { localDefaults } from "./config.ts";

const repoFile = (path: string) => readFile(new URL(`../../../${path}`, import.meta.url), "utf8");
const compose = await repoFile("infra/compose.yaml");
const workflow = await repoFile(".github/workflows/ci.yml");
const rootScripts = (
  JSON.parse(await repoFile("package.json")) as { scripts: Record<string, string> }
).scripts;
const liveDockerfile = await repoFile("services/live/Dockerfile");
const liveCli = await repoFile("services/live/src/cli.ts");
const apiConfig = await repoFile("apps/api/src/config.ts");
const envExample = await repoFile(".env.example");

const WORKSPACE_DIRS = ["apps", "packages", "services"] as const;
const workspacePackages = new Map<string, { dir: string; deps: string[] }>();
for (const parent of WORKSPACE_DIRS) {
  for (const entry of await readdir(new URL(`../../../${parent}`, import.meta.url))) {
    let text: string;
    try {
      text = await repoFile(`${parent}/${entry}/package.json`);
    } catch {
      continue;
    }
    const manifest = JSON.parse(text) as {
      name: string;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })
      .filter(([, version]) => version.startsWith("workspace:"))
      .map(([name]) => name);
    workspacePackages.set(manifest.name, { dir: `${parent}/${entry}`, deps });
  }
}

function workspaceClosure(name: string, seen = new Set<string>()): Set<string> {
  if (seen.has(name)) return seen;
  seen.add(name);
  for (const dep of workspacePackages.get(name)?.deps ?? []) workspaceClosure(dep, seen);
  return seen;
}

function composeService(name: string): string {
  const match = new RegExp(
    `^ {2}${name}:\\s*$([\\s\\S]*?)(?=^ {2}[a-z][\\w-]*:\\s*$|^[a-z])`,
    "m",
  ).exec(compose);
  return match?.[1] ?? "";
}

function areaPatterns(name: string): string[] {
  const block =
    new RegExp(`^( +)${name}: \\|\\n((?:\\1 {2}\\S.*\\n)+)`, "m").exec(workflow)?.[2] ?? "";
  return block
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function images(yaml: string): string[] {
  return [...yaml.matchAll(/^\s*image:\s*(\S+)\s*$/gm)].map((match) => match[1] ?? "");
}

function pulledImages(yaml: string): string[] {
  return yaml
    .split(/^(?= {2}[a-z][\w-]*:\s*$)/m)
    .filter((service) => !/^\s+build:/m.test(service))
    .flatMap(images);
}

describe("local infrastructure files", () => {
  it.each([
    ["infra/compose.yaml", pulledImages(compose), 3],
    [".github/workflows/ci.yml", images(workflow), 3],
  ])("%s pins every pulled image by tag and digest", (_path, refs, count) => {
    expect(refs).toHaveLength(count);
    for (const ref of refs) {
      expect(ref).toMatch(/^[a-z0-9./-]+:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}$/);
    }
  });

  it("runs the database under an init and probes it without leaving a child for the postmaster to adopt", () => {
    const db = composeService("db");
    expect(db).toMatch(/^ {4}init: true$/m);
    const probe = /^ {6}test: \["CMD-SHELL", "(.*)"\]$/m.exec(db)?.[1] ?? "";
    expect(probe).toMatch(/^exec pg_isready -q -t (\d+) /);
    const probeSeconds = Number(/-t (\d+)/.exec(probe)?.[1]);
    const timeoutSeconds = Number(/^ {6}timeout: (\d+)s$/m.exec(db)?.[1]);
    expect(timeoutSeconds).toBeGreaterThan(probeSeconds);
  });

  it("runs CI against the same database image as Compose", () => {
    const timescale = (yaml: string) => images(yaml).find((ref) => ref.includes("timescaledb"));
    expect(timescale(workflow)).toBe(timescale(compose));
  });

  it("runs CI against the same Valkey image as Compose", () => {
    const valkey = (yaml: string) => images(yaml).find((ref) => ref.startsWith("valkey/valkey:"));
    expect(valkey(workflow)).toBeDefined();
    expect(valkey(workflow)).toBe(valkey(compose));
  });

  it("falls back to the defaults for empty as well as unset Compose variables", () => {
    expect(compose).not.toMatch(/\$\{[A-Z0-9_]+-/);
    const password = /POSTGRES_PASSWORD: \$\{POSTGRES_PASSWORD(:?-)([^}]*)\}/.exec(compose);
    expect(password?.slice(1)).toEqual([":-", localDefaults.password]);
  });

  it("uses the config defaults for the database user and name", () => {
    expect(compose).toContain(`\${POSTGRES_USER:-${localDefaults.user}}`);
    expect(compose).toContain(`\${POSTGRES_DB:-${localDefaults.database}}`);
    expect(workflow).toContain(`POSTGRES_USER: ${localDefaults.user}\n`);
    expect(workflow).toContain(`POSTGRES_DB: ${localDefaults.database}\n`);
  });
});

describe("local run scripts", () => {
  const profiles = [
    ...new Set([...compose.matchAll(/profiles: \["([a-z-]+)"\]/g)].map((m) => m[1])),
  ];

  it.each(["infra:down", "infra:ps", "infra:logs"])("%s names every Compose profile", (script) => {
    expect(profiles.length).toBeGreaterThan(0);
    for (const profile of profiles) {
      expect(rootScripts[script]).toContain(`--profile ${profile} `);
    }
  });

  it("infra:up:live waits for the services the live profile needs, not for the live engine", () => {
    const script = rootScripts["infra:up:live"] ?? "";
    expect(script).toMatch(/--wait\b/);
    expect(script).toMatch(/ db valkey centrifugo$/);
    expect(script).not.toMatch(/\blive$/);
  });

  it("live:up starts the live engine without waiting for its health check", () => {
    const script = rootScripts["live:up"] ?? "";
    expect(script).toMatch(/--profile live up -d .*\blive$/);
    expect(script).not.toContain("--wait");
  });
});

describe("ports", () => {
  const apiDefault = Number(/DEFAULT_API_PORT = (\d+)/.exec(apiConfig)?.[1]);
  const live = composeService("live");
  const hostPort = /"127\.0\.0\.1:\$\{LIVE_PORT:-(\d+)\}:(\d+)"/.exec(live);
  const runDefault = Number(/DEFAULT_RUN_PORT = (\d+)/.exec(liveCli)?.[1]);
  const replayDefault = Number(/DEFAULT_REPLAY_PORT = (\d+)/.exec(liveCli)?.[1]);

  it("gives the API, the live engine and its replay server distinct defaults", () => {
    expect(apiDefault).toBe(8787);
    expect(new Set([apiDefault, runDefault, replayDefault]).size).toBe(3);
    expect(Number(hostPort?.[1])).toBe(runDefault);
  });

  it("runs the live container, its health check and its host port on the run default", () => {
    expect(Number(hostPort?.[2])).toBe(runDefault);
    expect(live).toContain(`fetch('http://127.0.0.1:${runDefault}/healthz')`);
    expect(liveDockerfile).toContain(`"--port", "${runDefault}"]`);
  });

  it("lists LIVE_PORT in .env.example", () => {
    expect(envExample).toMatch(/^LIVE_PORT=$/m);
  });
});

describe("database job gate", () => {
  const integrationPackages = [
    ...workflow.matchAll(/pnpm --filter (@gerlines\/[\w-]+) test:integration/g),
  ].map((match) => match[1] ?? "");

  it("covers every package whose integration tests run, with its workspace dependencies", () => {
    const paths = areaPatterns("AREA_DB");
    expect(integrationPackages.length).toBeGreaterThan(0);
    for (const name of integrationPackages) {
      for (const dep of workspaceClosure(name)) {
        const dir = workspacePackages.get(dep)?.dir;
        expect(dir, dep).toBeDefined();
        expect(paths, `AREA_DB misses ${dep}`).toContain(`${dir}/**`);
      }
    }
  });

  it("runs every job when a workflow changes", () => {
    expect(areaPatterns("AREA_ALL")).toEqual([".github/workflows/**"]);
  });
});

describe("web job gate", () => {
  const notLoadedByTheBuild = new Map([
    [
      "@gerlines/api",
      "dev server only: apps/web/vite/api-plugin.ts imports it inside configureServer",
    ],
  ]);

  it("covers the web app and every workspace package its build and suite load", () => {
    const paths = areaPatterns("AREA_WEB");
    const web = workspacePackages.get("@gerlines/web");
    expect(web).toBeDefined();
    const loaded = new Set<string>(["@gerlines/web"]);
    for (const dep of web?.deps ?? []) {
      if (!notLoadedByTheBuild.has(dep)) workspaceClosure(dep, loaded);
    }
    for (const name of loaded) {
      const dir = workspacePackages.get(name)?.dir;
      expect(dir, name).toBeDefined();
      expect(paths, `AREA_WEB misses ${name}`).toContain(`${dir}/**`);
    }
  });

  it("keeps the API out of the web build, as the exception above says", async () => {
    const plugin = await repoFile("apps/web/vite/api-plugin.ts");
    expect(plugin).toContain('await import("@gerlines/api")');
    const buildFiles = [
      "apps/web/vite.config.ts",
      ...(await readdir(new URL("../../../apps/web/vite", import.meta.url)))
        .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
        .map((name) => `apps/web/vite/${name}`),
    ];
    expect(buildFiles).toContain("apps/web/vite/api-plugin.ts");
    for (const path of buildFiles) {
      expect(staticApiImports(await repoFile(path)), path).toEqual([]);
    }
  });

  it("finds static, side-effect and re-exported API imports, but not type or lazy ones", () => {
    expect(
      staticApiImports(
        [
          'import { createApp } from "@gerlines/api";',
          "import {\n  createApp,\n} from '@gerlines/api/app';",
          'import "@gerlines/api";',
          'export { createApp } from "@gerlines/api";',
          'import type { App } from "@gerlines/api";',
          'const api = await import("@gerlines/api");',
          'import { defineConfig } from "vite";',
        ].join("\n"),
      ),
    ).toHaveLength(4);
  });
});

function staticApiImports(source: string): string[] {
  const api = String.raw`["']@gerlines\/api(?:\/[^"']*)?["']`;
  const patterns = [
    new RegExp(String.raw`^\s*import\s+(?!type\b)[^;]*?\bfrom\s*${api}`, "gm"),
    new RegExp(String.raw`^\s*import\s*${api}`, "gm"),
    new RegExp(String.raw`^\s*export\s+(?!type\b)[^;]*?\bfrom\s*${api}`, "gm"),
  ];
  return patterns.flatMap((pattern) => [...source.matchAll(pattern)].map((match) => match[0]));
}

describe("pinned workflow linters", () => {
  it("pins the same zizmor in the CI policy job and the weekly online lint", async () => {
    const audit = await repoFile(".github/workflows/audit.yml");
    const pin = (yaml: string) => [
      /^\s+ZIZMOR_VERSION: "([^"]+)"$/m.exec(yaml)?.[1],
      /^\s+ZIZMOR_SHA256: ([0-9a-f]{64})$/m.exec(yaml)?.[1],
    ];
    expect(pin(workflow)[1]).toBeDefined();
    expect(pin(audit)).toEqual(pin(workflow));
  });
});

describe("the ci-ok aggregate", () => {
  const jobsBlock = /^jobs:\n([\s\S]*)/m.exec(workflow)?.[1] ?? "";
  const jobs = [...jobsBlock.matchAll(/^ {2}([a-z][\w-]*):\s*$/gm)].map((match) => match[1] ?? "");
  const ciOk =
    /^ {2}ci-ok:\n([\s\S]*?)(?=^ {2}[a-z][\w-]*:\s*$|(?![\s\S]))/m.exec(jobsBlock)?.[1] ?? "";
  const needs =
    /^ {4}needs: \[([^\]]*)\]/m
      .exec(ciOk)?.[1]
      ?.split(",")
      .map((job) => job.trim()) ?? [];

  it("needs every other job of ci.yml, so a job left out cannot fail silently", () => {
    expect(jobs.length).toBeGreaterThan(5);
    expect(jobs).toContain("ci-ok");
    expect([...needs].sort()).toEqual(jobs.filter((job) => job !== "ci-ok").sort());
  });

  it("runs whatever happened to the jobs it needs", () => {
    expect(ciOk).toMatch(/^ {4}if: \$\{\{ always\(\) \}\}$/m);
  });
});
