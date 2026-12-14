import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

// Copies each artefact the registry names into `target`, only from a candidate file with the registry's hash, so a
// file that is regenerated elsewhere never replaces the one this checkout's code was released with.
export function syncArtefacts(registry, { target, candidates }) {
  const result = { held: [], missing: [] };
  for (const { artefact } of registry.entries) {
    if (!artefact) continue;
    const copy = join(target, artefact.path);
    const matches = (file) => existsSync(file) && sha256(file) === artefact.sha256;
    if (!matches(copy)) {
      const source = candidates(artefact.path).find(matches);
      if (!source) {
        result.missing.push(artefact.path);
        continue;
      }
      mkdirSync(dirname(copy), { recursive: true });
      copyFileSync(source, copy);
    }
    result.held.push(artefact.path);
  }
  return result;
}
