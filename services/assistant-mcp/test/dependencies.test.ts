import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";

interface Importer {
  readonly dependencies?: Record<string, { readonly version: string }>;
  readonly devDependencies?: Record<string, { readonly version: string }>;
}

interface Snapshot {
  readonly dependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
}

interface Lockfile {
  readonly importers: Record<string, Importer>;
  readonly snapshots: Record<string, Snapshot | null>;
}

const LOCKFILE = new URL("../../../pnpm-lock.yaml", import.meta.url);
const SELF = "services/assistant-mcp";

/** Packages that call a hosted or local language model, or wrap one. */
const MODEL_PROVIDER =
  /^(openai|anthropic|@anthropic-ai\/.+|@google\/(genai|generative-ai)|@google-cloud\/(vertexai|aiplatform)|ai|@ai-sdk\/.+|langchain|@langchain\/.+|llamaindex|cohere-ai|@mistralai\/.+|ollama|groq-sdk|replicate|together-ai|@huggingface\/inference|@aws-sdk\/client-bedrock.*|@azure\/openai)$/;

const lock = load(readFileSync(LOCKFILE, "utf8")) as Lockfile;

/** Every package name reachable from an importer, through workspace links and the snapshots. */
function closure(importer: string, withDev: boolean): Set<string> {
  const names = new Set<string>();
  const seen = new Set<string>();
  const visitSnapshot = (name: string, version: string) => {
    const key = `${name}@${version}`;
    names.add(name);
    if (seen.has(key)) return;
    seen.add(key);
    const snapshot = lock.snapshots[key] ?? {};
    for (const [dep, depVersion] of Object.entries({
      ...snapshot.dependencies,
      ...snapshot.optionalDependencies,
    })) {
      visitSnapshot(dep, depVersion);
    }
  };
  const visitImporter = (path: string, dev: boolean) => {
    if (seen.has(path)) return;
    seen.add(path);
    const entry = lock.importers[path];
    if (!entry) throw new Error(`no importer ${path}`);
    const deps = { ...entry.dependencies, ...(dev ? entry.devDependencies : {}) };
    for (const [name, { version }] of Object.entries(deps)) {
      names.add(name);
      if (version.startsWith("link:")) {
        visitImporter(posix.normalize(posix.join(path, version.slice("link:".length))), false);
      } else {
        visitSnapshot(name, version);
      }
    }
  };
  visitImporter(importer, withDev);
  return names;
}

describe("the dependency tree", () => {
  it("runs on the tool package, the schema package, the MCP server SDK and zod, nothing else", () => {
    expect([...closure(SELF, false)].sort()).toEqual([
      "@gerlines/assistant-tools",
      "@gerlines/schema",
      "@modelcontextprotocol/core",
      "@modelcontextprotocol/server",
      "zod",
    ]);
  });

  it("holds no model provider package, development dependencies included", () => {
    const names = [...closure(SELF, true)];
    expect(names.length).toBeGreaterThan(20);
    expect(names.filter((name) => MODEL_PROVIDER.test(name))).toEqual([]);
  });

  it("pins the SDK to an exact version", () => {
    const self = lock.importers[SELF];
    expect(self?.dependencies?.["@modelcontextprotocol/server"]?.version).toBe("2.4.0");
    expect(self?.devDependencies?.["@modelcontextprotocol/client"]?.version).toBe("2.4.0");
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(manifest.dependencies["@modelcontextprotocol/server"]).toBe("2.4.0");
    expect(manifest.devDependencies["@modelcontextprotocol/client"]).toBe("2.4.0");
  });
});
