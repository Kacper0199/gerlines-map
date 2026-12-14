import { writeFileSync } from "node:fs";
import { loadGoldenSet } from "../src/case.ts";
import {
  buildReferenceSets,
  REFERENCE_FORMS_FILE,
  REFERENCE_SEEDS_FILE,
  serializeCandidates,
} from "../src/reference-forms.ts";
import { loadCandidates } from "../src/runner.ts";

const sets = buildReferenceSets(loadGoldenSet(), loadCandidates());
writeFileSync(REFERENCE_FORMS_FILE, serializeCandidates(sets.forms));
writeFileSync(REFERENCE_SEEDS_FILE, serializeCandidates(sets.seeds));
process.stdout.write(
  `${sets.forms.length} reference forms, ${sets.seeds.length} seeded wrong, ${sets.leftOut.length} left out\n`,
);
for (const item of sets.leftOut) process.stdout.write(`left out ${item.id}: ${item.why}\n`);
