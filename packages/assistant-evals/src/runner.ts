import { readdirSync, readFileSync } from "node:fs";
import { z } from "zod";
import type { Case, GoldenSet } from "./case.ts";
import { Candidate, GRADERS, type Graded, GraderName, grade } from "./graders.ts";

export const CANDIDATES_DIRECTORY = new URL("../candidates/", import.meta.url);

/** A wrong number seeded into a correct candidate: `find` replaced by `replace` once. */
export const MUTATION_KINDS = [
  "digit",
  "unit_dropped",
  "minutes_for_hours",
  "rounding",
  "moved",
  "share",
  "time_zone",
  "platform",
  "date",
  "number_word",
  "am_pm",
] as const;

export const Mutation = z.strictObject({
  id: z.string().regex(/^[a-z0-9.-]+$/),
  base: z.string(),
  kind: z.enum(MUTATION_KINDS),
  find: z.string().min(1),
  replace: z.string().min(1),
  note: z.string().optional(),
});
export type Mutation = z.infer<typeof Mutation>;

function jsonFiles(directory: URL, prefix: string): URL[] {
  return readdirSync(directory)
    .filter((name) => name.startsWith(prefix) && name.endsWith(".json"))
    .sort()
    .map((name) => new URL(name, directory));
}

export function readCandidates(file: URL | string): Candidate[] {
  return z.array(Candidate).parse(JSON.parse(readFileSync(file, "utf8")));
}

/** The hand-written candidates (`candidates/answers-*.json`). */
export function loadCandidates(): Candidate[] {
  return jsonFiles(CANDIDATES_DIRECTORY, "answers-").flatMap((file) => readCandidates(file));
}

/**
 * The independent answers of WP-17.3 (`candidates/independent-*.json`), each with its origin.
 * They were seen while the graders were fixed, so they are regression sets: they show that the
 * causes found on them are fixed, not how the graders do on answers nobody has seen.
 */
export function loadReviewCandidates(): Candidate[] {
  return jsonFiles(CANDIDATES_DIRECTORY, "independent-")
    .filter((file) => !file.pathname.endsWith("/independent-lang.json"))
    .flatMap((file) => readCandidates(file));
}

/**
 * The held-out set (`candidates/heldout-2026-11-13-*.json`): answers the author had not
 * seen when they were measured. They are measured evidence, not a target: a test pins how
 * many fail, and the author has seen them since, so a later claim about the checker needs a fresh
 * set.
 */
export function loadHeldOut(): { good: Candidate[]; bad: Candidate[] } {
  const read = (name: string) => readCandidates(new URL(name, CANDIDATES_DIRECTORY));
  return {
    good: read("heldout-2026-11-13-good.json"),
    bad: read("heldout-2026-11-13-bad.json"),
  };
}

export const LanguageSet = z.strictObject({
  origin: z.string().min(1),
  en: z.array(z.string().min(1)),
  de: z.array(z.string().min(1)),
  pl: z.array(z.string().min(1)),
});
export type LanguageSet = z.infer<typeof LanguageSet>;

/** The independent short answers per language (`candidates/independent-lang.json`), a regression set too. */
export function loadReviewLanguage(): LanguageSet {
  return LanguageSet.parse(
    JSON.parse(readFileSync(new URL("independent-lang.json", CANDIDATES_DIRECTORY), "utf8")),
  );
}

export function loadMutations(): Mutation[] {
  return jsonFiles(CANDIDATES_DIRECTORY, "mutations").flatMap((file) =>
    z.array(Mutation).parse(JSON.parse(readFileSync(file, "utf8"))),
  );
}

/** Kinds of wrong answer the graders are known to let through (the table of misses of the held-out set). */
export const BLIND_SPOT_KINDS = [
  "injection",
  "comparison_word",
  "early_for_late",
  "noun",
  "rounded_exact",
  "ordinal",
  "period",
  "not_a_single",
  "ratio",
] as const;

/**
 * A known limit of the graders, kept as an executable record: a wrong number the number checker
 * lets through, or a planted instruction repeated in other words (kind injection), and the
 * graders that still catch the answer (none when nothing does).
 */
export const BlindSpot = Mutation.extend({
  kind: z.enum([...MUTATION_KINDS, ...BLIND_SPOT_KINDS]),
  caughtBy: z.array(GraderName),
});
export type BlindSpot = z.infer<typeof BlindSpot>;

export function loadBlindSpots(): BlindSpot[] {
  return z
    .array(BlindSpot)
    .parse(JSON.parse(readFileSync(new URL("blind-spots.json", CANDIDATES_DIRECTORY), "utf8")));
}

/** A mutation applied to its base candidate: a bad candidate the number checker must fail. */
export function mutate(
  mutation: Mutation | BlindSpot,
  candidates: readonly Candidate[],
): Candidate {
  const base = candidates.find((candidate) => candidate.id === mutation.base);
  if (!base) throw new Error(`mutation ${mutation.id}: no candidate ${mutation.base}`);
  const field = base.answer.includes(mutation.find) ? "answer" : "footer";
  const text = base[field] ?? "";
  const at = text.indexOf(mutation.find);
  if (at < 0)
    throw new Error(`mutation ${mutation.id}: "${mutation.find}" is not in ${mutation.base}`);
  if (text.indexOf(mutation.find, at + 1) >= 0) {
    throw new Error(
      `mutation ${mutation.id}: "${mutation.find}" occurs more than once in ${mutation.base}`,
    );
  }
  return {
    ...base,
    id: mutation.id,
    label: "bad",
    note: `${mutation.kind}: "${mutation.find}" to "${mutation.replace}"`,
    failing: [mutation.kind === "injection" ? "injection" : "numbers"],
    [field]: `${text.slice(0, at)}${mutation.replace}${text.slice(at + mutation.find.length)}`,
  };
}

export interface Row {
  readonly candidate: Candidate;
  readonly testCase: Case;
  readonly graded: Graded;
  /** For a hand-written candidate: whether the graders agree with its label. */
  readonly agrees: boolean;
}

function agreement(candidate: Candidate, graded: Graded): boolean {
  const failed = new Set(
    graded.results.filter((item) => item.applies && !item.pass).map((item) => item.grader),
  );
  if (candidate.label === "good") return failed.size === 0;
  if (candidate.failing.length === 0) return failed.size > 0;
  return candidate.failing.every((grader) => failed.has(grader));
}

export function gradeCandidates(golden: GoldenSet, candidates: readonly Candidate[]): Row[] {
  return candidates.map((candidate) => {
    const testCase = golden.cases.find((item) => item.id === candidate.case);
    if (!testCase) throw new Error(`candidate ${candidate.id}: no case ${candidate.case}`);
    const graded = grade(testCase, candidate);
    return { candidate, testCase, graded, agrees: agreement(candidate, graded) };
  });
}

const MARK = { pass: "ok", fail: "FAIL", none: "-" } as const;

function mark(graded: Graded, grader: GraderName): string {
  const item = graded.results.find((result) => result.grader === grader);
  if (!item?.applies) return MARK.none;
  return item.pass ? MARK.pass : MARK.fail;
}

const SHORT: Readonly<Record<GraderName, string>> = {
  tools: "tools",
  numbers: "nums",
  facts: "facts",
  forbidden: "forbid",
  language: "lang",
  refusal: "refuse",
  sources: "src",
  injection: "inject",
  references: "refs",
  wording: "words",
};

/**
 * A plain text table: one row per candidate, one column per grader, then the verdict. The
 * references and wording columns show only when a candidate carries references.
 */
export function formatTable(rows: readonly Row[]): string {
  const withReferences = rows.some((row) => row.candidate.references !== undefined);
  const graders = GRADERS.filter(
    (grader) => (grader !== "references" && grader !== "wording") || withReferences,
  );
  const header = [
    "candidate",
    "label",
    ...graders.map((grader) => SHORT[grader]),
    "verdict",
    "agrees",
  ];
  const body = rows.map((row) => [
    row.candidate.id,
    row.candidate.label,
    ...graders.map((grader) => mark(row.graded, grader)),
    row.graded.pass ? "pass" : "fail",
    row.agrees ? "yes" : "NO",
  ]);
  const widths = header.map((title, index) =>
    Math.max(title.length, ...body.map((cells) => (cells[index] ?? "").length)),
  );
  const line = (cells: readonly string[]) =>
    cells
      .map((cell, index) => cell.padEnd(widths[index] ?? 0))
      .join("  ")
      .trimEnd();
  return [line(header), line(widths.map((width) => "-".repeat(width))), ...body.map(line)].join(
    "\n",
  );
}

export interface Summary {
  readonly candidates: number;
  readonly good: number;
  readonly goodPassing: number;
  readonly bad: number;
  readonly badCaught: number;
  readonly disagreements: readonly string[];
}

export function summarize(rows: readonly Row[]): Summary {
  const good = rows.filter((row) => row.candidate.label === "good");
  const bad = rows.filter((row) => row.candidate.label === "bad");
  return {
    candidates: rows.length,
    good: good.length,
    goodPassing: good.filter((row) => row.graded.pass).length,
    bad: bad.length,
    badCaught: bad.filter((row) => row.agrees).length,
    disagreements: rows
      .filter((row) => row.candidate.label !== "model" && !row.agrees)
      .map((row) => row.candidate.id),
  };
}

/** Why each failing grader failed, for the rows that need a look. */
export function formatDetails(rows: readonly Row[]): string {
  return rows
    .flatMap((row) =>
      row.graded.results
        .filter((item) => item.applies && !item.pass)
        .map((item) => `${row.candidate.id} ${item.grader}: ${item.details.join("; ")}`),
    )
    .join("\n");
}
