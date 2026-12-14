import { readFileSync, writeFileSync } from "node:fs";
import { freezeSet, Recording, serializeFrozenSet } from "../src/frozen.ts";
import { FROZEN_SPECS } from "../src/frozen-sets.ts";

const RECORDINGS = new URL("../../assistant-tools/test/fixtures/", import.meta.url);
const OUT = new URL("../fixtures/frozen/", import.meta.url);

const only = new Set(process.argv.slice(2));
for (const spec of FROZEN_SPECS) {
  if (only.size > 0 && !only.has(spec.id)) continue;
  const recording = Recording.parse(
    JSON.parse(readFileSync(new URL(`${spec.recording}.json`, RECORDINGS), "utf8")),
  );
  const set = await freezeSet(spec, recording);
  writeFileSync(new URL(`${spec.id}.json`, OUT), serializeFrozenSet(set));
  process.stdout.write(`${spec.id}: ${set.calls.length} calls\n`);
}
