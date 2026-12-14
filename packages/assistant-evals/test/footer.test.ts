import type { SuccessResult } from "@gerlines/assistant-tools";
import { describe, expect, it } from "vitest";
import { loadGoldenSet } from "../src/case.ts";
import { blockFooter, withBlockFooter } from "../src/footer.ts";
import { grade, gradeSources, turnResults } from "../src/graders.ts";
import { loadCandidates } from "../src/runner.ts";

const golden = loadGoldenSet();
const candidates = loadCandidates();

function caseNamed(id: string) {
  const found = golden.cases.find((item) => item.id === id);
  if (!found) throw new Error(`no case ${id}`);
  return found;
}

function goodFor(id: string) {
  const found = candidates.find((item) => item.case === id && item.label === "good");
  if (!found) throw new Error(`no good candidate for ${id}`);
  return found;
}

describe("the code-built footer of the sources blocks", () => {
  it.each([
    ["network-today.en", "Sources: "],
    ["network-today.de", "Quellen: "],
    ["network-today.pl", "Źródła: "],
  ])("%s names every source of the block with its licence, from the block alone", (id, words) => {
    const testCase = caseNamed(id);
    const turn = turnResults(testCase, goodFor(id));
    const footer = blockFooter(turn, testCase.language);
    const sources = turn.calls.flatMap(
      ({ call }) => (call.result as SuccessResult<unknown>).provenance.sources,
    );
    expect(sources.length).toBeGreaterThan(0);
    expect(footer?.startsWith(words)).toBe(true);
    for (const source of sources) {
      expect(footer).toContain(`${source.name} (${source.licence})`);
    }
    expect(footer).not.toMatch(/[;/\u00b7"]|--/);
  });

  it("is what the sources grader reads: without it a statistic's answer has no footer", () => {
    const testCase = caseNamed("network-today.en");
    const written = goodFor("network-today.en");
    const turn = turnResults(testCase, written);
    expect(gradeSources(written, turn, testCase)).toMatchObject({
      pass: false,
      applies: true,
      details: expect.arrayContaining(["no source footer"]),
    });
    expect(gradeSources(withBlockFooter(written, turn, "en"), turn, testCase)).toMatchObject({
      pass: true,
      applies: true,
    });
    expect(
      grade(testCase, written).results.find((item) => item.grader === "sources"),
    ).toMatchObject({ pass: true, applies: true });
  });

  it("keeps a candidate's own footer for the train detail and adds the block lines after it", () => {
    const own = candidates.find((item) => item.footer !== undefined && item.label === "good");
    if (!own) throw new Error("no candidate with a footer");
    const testCase = caseNamed(own.case);
    const turn = turnResults(testCase, own);
    const shown = withBlockFooter(own, turn, testCase.language);
    expect(shown.footer?.startsWith(own.footer ?? "")).toBe(true);
  });

  it("builds nothing for a turn whose results name no block source and no data time", () => {
    const testCase = caseNamed("network-today.en");
    expect(blockFooter({ calls: [], unfrozen: [] }, testCase.language)).toBeUndefined();
  });
});
