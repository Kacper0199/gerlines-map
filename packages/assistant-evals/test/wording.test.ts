import { ground } from "@gerlines/assistant-grounding";
import { describe, expect, it } from "vitest";
import type { Case } from "../src/case.ts";
import { loadGoldenSet } from "../src/case.ts";
import { type Candidate, gradeWording } from "../src/graders.ts";
import { draftOf, recordsOf, turnCalls } from "../src/references.ts";

const golden = loadGoldenSet();

function candidateOf(caseId: string, draft: string): Candidate {
  const testCase = golden.cases.find((entry) => entry.id === caseId) as Case;
  const all = testCase.frozen?.calls ?? [];
  const toolCalls = testCase.turnCalls.map((index) => ({
    tool: (all[index] as { tool: string }).tool as Candidate["toolCalls"][number]["tool"],
    input: (all[index] as { input: Record<string, unknown> }).input,
  }));
  const turn = turnCalls(testCase, toolCalls);
  const grounded = ground(draft, {
    language: testCase.language,
    calls: turn.calls,
    earlierCalls: turn.earlierCalls,
  });
  return {
    id: "wording",
    case: caseId,
    label: "good",
    failing: [],
    answer: grounded.answer,
    toolCalls,
    refusal: null,
    references: recordsOf(grounded),
  };
}

describe("the wording grader reads the shadow findings (D-098)", () => {
  const caseId = "train-month-two-categories.en";
  const testCase = golden.cases.find((entry) => entry.id === caseId) as Case;

  it("fails a comparison word before the exact value, which the service does not refuse", () => {
    const draft =
      "In {{0:period.from|month}} the number 194 ran under {{0:groups.total}} categories.";
    const candidate = candidateOf(caseId, draft);
    expect(draftOf(candidate.answer, candidate.references ?? [])).toBe(draft);
    const graded = gradeWording(testCase, candidate);
    expect(graded).toMatchObject({ applies: true, pass: false });
    expect(graded.details).toEqual(['comparison_exact: "under 2"']);
  });

  it("passes the same answer without the comparison word, and does not apply without references", () => {
    const candidate = candidateOf(
      caseId,
      "In {{0:period.from|month}} the number 194 ran in {{0:groups.total}} categories.",
    );
    expect(gradeWording(testCase, candidate)).toMatchObject({ applies: true, pass: true });
    const { references: _, ...plain } = candidate;
    expect(gradeWording(testCase, plain)).toMatchObject({ applies: false });
  });
});
