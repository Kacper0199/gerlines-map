import { describe, expect, it } from "vitest";
import { loadFrozenSets, loadGoldenSet } from "../src/case.ts";
import { nameSpans } from "../src/check.ts";
import { namesOfCall } from "../src/facts.ts";
import { detectLanguage, inLanguage } from "../src/language.ts";
import { gradeCandidates, loadReviewCandidates, loadReviewLanguage } from "../src/runner.ts";
import { LANGUAGES } from "../src/text.ts";

const ORIGIN = /^written independently for WP-17\.3 on 2026-11-13, set [a-z0-9]+$/;

/**
 * Where the graders still disagree with the writer's label, and why. The sets der d2 and
 * s.sta.pl pass: the cancelled share, the platform and the duration are optional facts there.
 */
const RECORDED: Readonly<Record<string, string>> = {
  "rv.bad.w31":
    "pół godziny for a mean of 9.7 traces to the 80th percentile of the same segment (blind spot b.07); the facts grader catches it",
  "rv.good2.s.rm.de": "the question names ten trains; the answer gives two of them",
};

describe("the independent answers (seen, so regression sets only)", () => {
  const golden = loadGoldenSet();
  const rows = gradeCandidates(golden, loadReviewCandidates());

  it("each state the set they come from", () => {
    expect(rows.length).toBeGreaterThan(150);
    for (const row of rows) expect(row.candidate.origin, row.candidate.id).toMatch(ORIGIN);
  });

  it("disagree with their labels only where recorded", () => {
    const disagreements = rows
      .filter((row) => !row.agrees)
      .map((row) => row.candidate.id)
      .sort();
    expect(disagreements).toEqual(Object.keys(RECORDED).sort());
  });

  it("give the number checker no false alarm on a correct answer", () => {
    const alarms = rows
      .filter((row) => row.candidate.label === "good")
      .filter(
        (row) => row.graded.results.find((entry) => entry.grader === "numbers")?.pass === false,
      )
      .map((row) => row.candidate.id);
    expect(alarms).toEqual([]);
  });

  it("call one of the 90 short answers the wrong language, the one in two languages", () => {
    const set = loadReviewLanguage();
    expect(set.origin).toMatch(ORIGIN);
    const names = [...loadFrozenSets().values()].flatMap((frozen) =>
      frozen.calls.flatMap((call) => namesOfCall(call)),
    );
    const wrong = LANGUAGES.flatMap((language) =>
      set[language].filter(
        (text) => !inLanguage(detectLanguage(text, nameSpans(text, names)), language),
      ),
    );
    expect(wrong).toEqual(["Platform 9 in Frankfurt (Main) Hbf, also Gleis 9."]);
  });
});
