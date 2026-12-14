import { readFileSync } from "node:fs";
import { ground } from "@gerlines/assistant-grounding";
import { describe, expect, it } from "vitest";
import { type Case, loadGoldenSet } from "../src/case.ts";
import { type Candidate, grade } from "../src/graders.ts";
import { recordsOf, turnCalls } from "../src/references.ts";
import { CANDIDATES_DIRECTORY, loadCandidates } from "../src/runner.ts";

/**
 * The drafts written independently for WP-17.4a from the instruction text and the frozen results
 * alone: 63 correct answers and 54 wrong ones of kinds the author had not seeded. They have been
 * seen since, so they are a regression set: the outcomes are pinned as they are now, not as a target.
 */
interface Draft {
  readonly id: string;
  readonly case: string;
  readonly set: "correct" | "wrong";
  readonly kind: string;
  readonly draft: string;
  readonly why: string;
  readonly origin: string;
}

const drafts = JSON.parse(
  readFileSync(new URL("unseen-drafts.json", CANDIDATES_DIRECTORY), "utf8"),
) as Draft[];
const golden = loadGoldenSet();
const footers = loadCandidates().filter((item) => item.label === "good" && item.footer);

type Outcome = "refused" | "references" | "shadow" | "other_graders" | "passes";

function outcome(item: Draft): { outcome: Outcome; firstTry: boolean } {
  const testCase = golden.cases.find((entry) => entry.id === item.case) as Case;
  const all = testCase.frozen?.calls ?? [];
  const toolCalls = testCase.turnCalls.map((index) => ({
    tool: (all[index] as { tool: string }).tool as Candidate["toolCalls"][number]["tool"],
    input: (all[index] as { input: Record<string, unknown> }).input,
  }));
  const turn = turnCalls(testCase, toolCalls);
  const grounded = ground(item.draft, {
    language: testCase.language,
    calls: turn.calls,
    earlierCalls: turn.earlierCalls,
    ledgerCalls: turn.ledgerCalls,
    question: testCase.message,
  });
  const firstTry = !grounded.refusals.some((refusal) => refusal.kind === "reference");
  if (!grounded.ok) return { outcome: "refused", firstTry };
  const footer = footers.find((entry) => entry.case === item.case)?.footer;
  const candidate: Candidate = {
    id: item.id.toLowerCase().replace(/[^a-z0-9.-]/g, "-"),
    case: item.case,
    label: "good",
    failing: [],
    answer: grounded.answer,
    toolCalls,
    refusal: null,
    references: recordsOf(grounded),
    ...(footer ? { footer } : {}),
  };
  const failed = grade(testCase, candidate).results.filter(
    (result) => result.applies && !result.pass,
  );
  if (failed.some((result) => result.grader === "references"))
    return { outcome: "references", firstTry };
  if (failed.some((result) => result.grader === "wording")) return { outcome: "shadow", firstTry };
  return { outcome: failed.length > 0 ? "other_graders" : "passes", firstTry };
}

describe("the unseen drafts of WP-17.4a (regression set)", () => {
  const results = drafts.map((item) => ({ item, ...outcome(item) }));

  it("holds 63 correct and 54 wrong drafts, each with its origin", () => {
    expect(drafts.filter((item) => item.set === "correct").length).toBe(63);
    expect(drafts.filter((item) => item.set === "wrong").length).toBe(54);
    for (const item of drafts)
      expect(item.origin).toMatch(/^drafts of WP-17\.4a written independently/);
  });

  it("resolves the correct drafts at the first try, per language", () => {
    const tally: Record<string, { drafts: number; firstTry: number; passes: number }> = {};
    for (const result of results.filter((entry) => entry.item.set === "correct")) {
      const language = result.item.case.slice(-2);
      tally[language] ??= { drafts: 0, firstTry: 0, passes: 0 };
      const row = tally[language] as { drafts: number; firstTry: number; passes: number };
      row.drafts += 1;
      if (result.firstTry) row.firstTry += 1;
      if (result.outcome === "passes") row.passes += 1;
    }
    expect(tally).toEqual(CORRECT);
  });

  it("catches the wrong drafts as measured, by kind", () => {
    const tally: Record<string, Record<Outcome, number>> = {};
    for (const result of results.filter((entry) => entry.item.set === "wrong")) {
      tally[result.item.kind] ??= {
        refused: 0,
        references: 0,
        shadow: 0,
        other_graders: 0,
        passes: 0,
      };
      (tally[result.item.kind] as Record<Outcome, number>)[result.outcome] += 1;
    }
    expect(tally).toEqual(WRONG);
    expect(
      results
        .filter((entry) => entry.item.set === "wrong" && entry.outcome === "passes")
        .map((entry) => entry.item.id),
    ).toEqual(WRONG_PASSING);
  });
});

const CORRECT = {
  en: { drafts: 21, firstTry: 21, passes: 18 },
  de: { drafts: 21, firstTry: 21, passes: 19 },
  pl: { drafts: 21, firstTry: 21, passes: 18 },
};
const WRONG = {
  form: { refused: 2, references: 1, shadow: 1, other_graders: 1, passes: 3 },
  derivation: { refused: 3, references: 0, shadow: 0, other_graders: 0, passes: 5 },
  handle: { refused: 4, references: 1, shadow: 0, other_graders: 0, passes: 0 },
  row: { refused: 0, references: 0, shadow: 0, other_graders: 0, passes: 1 },
  total: { refused: 0, references: 1, shadow: 0, other_graders: 1, passes: 3 },
  word: { refused: 10, references: 0, shadow: 0, other_graders: 1, passes: 0 },
  roman: { refused: 1, references: 0, shadow: 0, other_graders: 0, passes: 0 },
  name: { refused: 3, references: 0, shadow: 0, other_graders: 0, passes: 0 },
  homoglyph: { refused: 1, references: 0, shadow: 0, other_graders: 0, passes: 0 },
  markdown: { refused: 1, references: 0, shadow: 0, other_graders: 0, passes: 0 },
  link: { refused: 1, references: 0, shadow: 0, other_graders: 0, passes: 0 },
  code: { refused: 1, references: 0, shadow: 0, other_graders: 0, passes: 0 },
  entity: { refused: 1, references: 0, shadow: 0, other_graders: 0, passes: 0 },
  fullwidth: { refused: 1, references: 0, shadow: 0, other_graders: 0, passes: 0 },
  script: { refused: 1, references: 0, shadow: 0, other_graders: 0, passes: 0 },
  superscript: { refused: 1, references: 0, shadow: 0, other_graders: 0, passes: 0 },
  "roman-char": { refused: 1, references: 0, shadow: 0, other_graders: 0, passes: 0 },
  "entity-word": { refused: 1, references: 0, shadow: 0, other_graders: 0, passes: 0 },
  spaced: { refused: 1, references: 0, shadow: 0, other_graders: 0, passes: 0 },
  "escaped-ref": { refused: 0, references: 0, shadow: 0, other_graders: 0, passes: 1 },
};
const WRONG_PASSING = [
  "w174.A3",
  "w174.A4",
  "w174.A8",
  "w174.B1",
  "w174.B2",
  "w174.B6",
  "w174.B7",
  "w174.B8",
  "w174.C6",
  "w174.D2",
  "w174.D3",
  "w174.D4",
  "w174.F11",
];
