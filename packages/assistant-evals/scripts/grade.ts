import { resolve } from "node:path";
import { loadGoldenSet } from "../src/case.ts";
import {
  formatDetails,
  formatTable,
  gradeCandidates,
  loadCandidates,
  loadMutations,
  mutate,
  readCandidates,
  summarize,
} from "../src/runner.ts";

const print = (text: string) => process.stdout.write(`${text}\n`);

const files = process.argv.slice(2).filter((argument) => !argument.startsWith("--"));
const golden = loadGoldenSet();
if (golden.problems.length > 0) {
  process.stderr.write(`${golden.problems.join("\n")}\n`);
  process.exit(2);
}
const handWritten = loadCandidates();
const candidates =
  files.length > 0
    ? files.flatMap((file) => readCandidates(resolve(process.env.INIT_CWD ?? process.cwd(), file)))
    : [...handWritten, ...loadMutations().map((mutation) => mutate(mutation, handWritten))];
const rows = gradeCandidates(golden, candidates);
print(formatTable(rows));
const summary = summarize(rows);
print("");
print(
  `${summary.candidates} candidates: ${summary.goodPassing} of ${summary.good} good pass, ${summary.badCaught} of ${summary.bad} bad caught by the graders their label names`,
);
if (process.argv.includes("--details")) print(`\n${formatDetails(rows)}`);
if (summary.disagreements.length > 0) {
  print(`disagreements: ${summary.disagreements.join(", ")}`);
  process.exit(1);
}
