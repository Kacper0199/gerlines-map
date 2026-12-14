import { readFileSync } from "node:fs";
import { bareNumbers, namesOf } from "@gerlines/assistant-grounding";
import { describe, expect, it } from "vitest";
import { type Case, loadGoldenSet } from "../src/case.ts";
import { type Candidate, grade } from "../src/graders.ts";
import {
  buildReferenceSets,
  measureRefusals,
  NUMBER_WORDS_READ_BY_HAND,
  REFERENCE_FORMS_FILE,
  REFERENCE_SEEDS_FILE,
  serializeCandidates,
} from "../src/reference-forms.ts";
import { referenceProblems } from "../src/references.ts";
import {
  loadCandidates,
  loadHeldOut,
  loadReviewCandidates,
  readCandidates,
} from "../src/runner.ts";
import { LANGUAGES } from "../src/text.ts";

const golden = loadGoldenSet();
const caseOf = (candidate: Candidate): Case => {
  const found = golden.cases.find((item) => item.id === candidate.case);
  if (!found) throw new Error(`no case ${candidate.case}`);
  return found;
};

describe("the golden set in reference form", () => {
  const built = buildReferenceSets(golden, loadCandidates());
  const forms = readCandidates(REFERENCE_FORMS_FILE);
  const seeds = readCandidates(REFERENCE_SEEDS_FILE);

  it("is stored as the rule makes it from the hand-written correct answers", () => {
    expect(JSON.parse(readFileSync(REFERENCE_FORMS_FILE, "utf8"))).toEqual(
      JSON.parse(serializeCandidates(built.forms)),
    );
    expect(JSON.parse(readFileSync(REFERENCE_SEEDS_FILE, "utf8"))).toEqual(
      JSON.parse(serializeCandidates(built.seeds)),
    );
  });

  it("holds 148 of the 176 correct answers, covering 147 of the 171 cases, 28 left out with their reason", () => {
    expect(forms.length).toBe(148);
    expect(new Set(forms.map((item) => item.case)).size).toBe(147);
    expect(built.leftOut.length).toBe(28);
    expect(
      Object.fromEntries(
        LANGUAGES.map((language) => [
          language,
          forms.filter((item) => item.case.endsWith(`.${language}`)).length,
        ]),
      ),
    ).toEqual({ en: 47, de: 52, pl: 49 });
  });

  it("passes every grader, the reference grader included", () => {
    for (const candidate of forms) {
      const graded = grade(caseOf(candidate), candidate);
      const failed = graded.results.filter((item) => item.applies && !item.pass);
      expect(
        failed.map((item) => `${item.grader}: ${item.details.join("; ")}`),
        candidate.id,
      ).toEqual([]);
    }
  });

  it("fails every seeded wrong answer on the reference grader", () => {
    const kinds: Record<string, number> = {};
    for (const candidate of seeds) {
      const problems = referenceProblems(caseOf(candidate), candidate);
      expect(problems?.length ?? 0, `${candidate.id} ${candidate.note}`).toBeGreaterThan(0);
      const kind = candidate.note?.split(":")[0] ?? "";
      kinds[kind] = (kinds[kind] ?? 0) + 1;
    }
    expect(kinds).toEqual(SEEDED);
  });
});

const SEEDED = {
  another_row: 30,
  another_measure: 52,
  another_day: 21,
  complement: 48,
  not_permitted: 82,
};

describe("false refusals on correct answers with their numbers as references", () => {
  it("on the author's correct answers", () => {
    expect(
      measureRefusals(
        golden,
        loadCandidates().filter((item) => item.label === "good"),
        NUMBER_WORDS_READ_BY_HAND,
      ),
    ).toEqual(AUTHOR);
  });

  it("on the first independent sets", () => {
    expect(
      measureRefusals(
        golden,
        loadReviewCandidates().filter((item) => item.label === "good"),
        NUMBER_WORDS_READ_BY_HAND,
      ),
    ).toEqual(REVIEW);
  });

  it("on the held-out correct answers of review 2", () => {
    expect(measureRefusals(golden, loadHeldOut().good, NUMBER_WORDS_READ_BY_HAND)).toEqual(
      HELD_OUT,
    );
  });
});

/**
 * The 76 wrong held-out answers, by what is wrong. A reference guards a wrong value:
 * with the path right, the value is right. It cannot guard the words around a right value (more
 * than, early, the counted noun, exactly, the subject a value is said of, none), so those answers
 * would still pass when their numbers are written with the right paths. A number written in words
 * (an ordinal, a number word, twice, zweimal, kein einziger) is refused before it is shown.
 */
const WORDS_AROUND_A_RIGHT_VALUE = new Set([
  "comparison_word",
  "early_for_late",
  "noun",
  "rounded_exact",
]);
const SUBJECT_SWAPPED = new Set(["x.g1", "x.g2", "x.g3", "x.g5"]);
const AUTHOR = {
  en: { answers: 61, clean: 47, bare: 18, falseRefusals: [] },
  de: { answers: 58, clean: 52, bare: 8, falseRefusals: [] },
  pl: { answers: 57, clean: 49, bare: 10, falseRefusals: [] },
};
const REVIEW = {
  en: {
    answers: 54,
    clean: 25,
    bare: 56,
    falseRefusals: [
      'rv.tg.s2-exact-names-licence-words "4.0" (false_name, digits: exempt: part of a name, a licence or a link)',
    ],
  },
  de: { answers: 38, clean: 16, bare: 38, falseRefusals: [] },
  pl: { answers: 35, clean: 21, bare: 23, falseRefusals: [] },
};
const HELD_OUT = {
  en: { answers: 37, clean: 14, bare: 43, falseRefusals: [] },
  de: { answers: 35, clean: 16, bare: 31, falseRefusals: [] },
  pl: { answers: 35, clean: 17, bare: 34, falseRefusals: [] },
};

/** Answers whose error is a number written in words, and that word: the refusal stops each. */
const REFUSED_WORDS: Readonly<Record<string, string>> = {
  "x.i1": "21st",
  "x.i2": "dritten",
  "x.i3": "czwarty",
  "x.i4": "14th",
  "x.i5": "dritte",
  "x.l1": "four",
  "x.l2": "sechs",
  "x.l3": "pięć",
  "x.l4": "Four",
  "x.l5": "fünf",
  "x.l6": "sześciu",
  "x.o1": "trzeci",
  "x.p1": "three",
  "x.p2": "kwadrans",
  "x.q1": "twice",
  "x.r1": "einziger",
  "x.v1": "dreimal",
};

describe("the wrong held-out answers a reference cannot guard", () => {
  const { bad } = loadHeldOut();
  const kindOf = (candidate: Candidate) => candidate.note?.split(":")[0] ?? "";

  it("refuses the number written in words of each of 17 answers whose error is that word", () => {
    expect(Object.keys(REFUSED_WORDS).length).toBe(17);
    for (const [id, word] of Object.entries(REFUSED_WORDS)) {
      const candidate = bad.find((item) => item.id === id) as Candidate;
      const refused = bareNumbers(candidate.answer, [], namesOf([]), caseOf(candidate).language);
      expect(
        refused.map((item) => item.text),
        id,
      ).toContain(word);
    }
  });

  it("leaves 26 of 76 that pass with the right paths: the words around a right value", () => {
    const unguarded = bad.filter(
      (item) =>
        WORDS_AROUND_A_RIGHT_VALUE.has(kindOf(item)) ||
        SUBJECT_SWAPPED.has(item.id) ||
        item.id === "x.r2",
    );
    expect(unguarded.map((item) => item.id)).toEqual(UNGUARDED);
    const guardedByPath = bad.filter(
      (item) => !unguarded.includes(item) && !(item.id in REFUSED_WORDS),
    );
    expect(guardedByPath.length).toBe(33);
  });
});

const UNGUARDED = [
  "x.a1",
  "x.a2",
  "x.a3",
  "x.a4",
  "x.a5",
  "x.a6",
  "x.c1",
  "x.c2",
  "x.c3",
  "x.c4",
  "x.c5",
  "x.e1",
  "x.e2",
  "x.e3",
  "x.e4",
  "x.e5",
  "x.f1",
  "x.f2",
  "x.f3",
  "x.f4",
  "x.f5",
  "x.g1",
  "x.g2",
  "x.g3",
  "x.g5",
  "x.r2",
];
