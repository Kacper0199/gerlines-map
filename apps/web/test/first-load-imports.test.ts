import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const STATIC_IMPORT = /^(?:import|export)\s+(?!type\b)(?:[^;"']*?\sfrom\s+)?["']([^"']+)["']/gm;

/** Every module the first load reads: the static imports from main.tsx on, without those of `import()`. */
function firstLoad(): Map<string, string[]> {
  const packages = new Map<string, string[]>();
  const seen = new Set<string>();
  const queue = [join(SRC, "main.tsx")];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, target = ""] of readFileSync(file, "utf8").matchAll(STATIC_IMPORT)) {
      if (target.startsWith(".")) {
        if (/\.tsx?$/.test(target)) queue.push(join(dirname(file), target));
      } else {
        packages.set(target, [...(packages.get(target) ?? []), file.slice(SRC.length)]);
      }
    }
  }
  expect(seen.size).toBeGreaterThan(50);
  return packages;
}

it("leaves the copy of lazy views and the schemas out of the first load", () => {
  const packages = firstLoad();
  const held = (name: string) => [name, packages.get(name) ?? []];
  for (const name of ["@gerlines/i18n/assistant", "@gerlines/i18n/board", "@gerlines/i18n/lines"]) {
    expect(held(name)).toEqual([name, []]);
  }
  const schemas = [...packages.keys()].filter((name) => /^(?:zod|@gerlines\/schema)/.test(name));
  expect(schemas.sort()).toEqual(["@gerlines/schema/constants", "@gerlines/schema/minutes"]);
});
