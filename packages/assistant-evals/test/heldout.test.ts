import { describe, expect, it } from "vitest";
import { loadGoldenSet } from "../src/case.ts";
import { gradeCandidates, loadHeldOut } from "../src/runner.ts";

/**
 * The held-out set, measured. These are the counts as they are, not a goal: a change
 * that moves one shows here, and the author has seen this set since, so it no longer
 * measures the checker on unseen answers.
 */
const MEASURED = {
  correctFailingNumbers: 19,
  correctFailingAnyGrader: 25,
  wrongPassingNumbers: 36,
  wrongPassingEveryGrader: 31,
} as const;

describe("the held-out set of review 2 (measured evidence)", () => {
  const golden = loadGoldenSet();
  const { good, bad } = loadHeldOut();
  const numbersPass = (row: ReturnType<typeof gradeCandidates>[number]) =>
    row.graded.results.find((entry) => entry.grader === "numbers")?.pass === true;

  it("holds 107 correct and 76 wrong answers, each with its origin", () => {
    expect(good.length).toBe(107);
    expect(bad.length).toBe(76);
    for (const item of [...good, ...bad])
      expect(item.origin, item.id).toMatch(/^held-out set of WP-17\.3 written independently/);
  });

  it("is graded as measured", () => {
    const correct = gradeCandidates(golden, good);
    const wrong = gradeCandidates(golden, bad);
    expect({
      correctFailingNumbers: correct.filter((row) => !numbersPass(row)).length,
      correctFailingAnyGrader: correct.filter((row) => !row.graded.pass).length,
      wrongPassingNumbers: wrong.filter(numbersPass).length,
      wrongPassingEveryGrader: wrong.filter((row) => row.graded.pass).length,
    }).toEqual(MEASURED);
  });
});
