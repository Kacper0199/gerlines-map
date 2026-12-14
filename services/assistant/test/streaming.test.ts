import { readFileSync } from "node:fs";
import type { ReferenceRecord } from "@gerlines/assistant-evals";
import { turnCalls } from "@gerlines/assistant-evals";
import { describe, expect, it } from "vitest";
import { AnswerStream, FIRST_TEXT_HOLD } from "../src/answer.ts";
import { caseOf, draft } from "./helpers.ts";

interface Golden {
  readonly id: string;
  readonly answer: string;
  readonly references: ReferenceRecord[];
  readonly toolCalls: { tool: string; input: Record<string, unknown> }[];
}

const GOLDEN = JSON.parse(
  readFileSync(
    new URL("../../../packages/assistant-evals/candidates/references-golden.json", import.meta.url),
    "utf8",
  ),
) as Golden[];

describe("an answer as it streams", () => {
  it.each([
    ["journey-options.de", "journey-options.de.good.ref"],
    ["network-today.pl", "network-today.pl.good.ref"],
  ])("gives %s out in many pieces, not at the end", (caseId, candidateId) => {
    const testCase = caseOf(caseId);
    const candidate = GOLDEN.find((item) => item.id === candidateId) as Golden;
    const turn = turnCalls(testCase, candidate.toolCalls as never);
    const stream = new AnswerStream(
      { language: testCase.language, calls: turn.calls, question: testCase.message },
      false,
    );
    const text = draft(candidate.answer, candidate.references);
    const pieces = text.match(/[\s\S]{1,12}/g) ?? [];
    const shown = pieces.map((piece) => stream.push(piece));
    const end = stream.end();
    expect(stream.refused).toBe(false);
    expect(shown.join("") + end.text).toBe(candidate.answer);
    const releases = shown.filter((out) => out !== "").length;
    const firstRelease = shown.findIndex((out) => out !== "");
    expect(releases).toBeGreaterThan(Math.floor(candidate.answer.length / 80) - 2);
    expect(shown.slice(0, firstRelease).join("").length).toBe(0);
    expect(pieces.slice(0, firstRelease + 1).join("").length).toBeLessThan(FIRST_TEXT_HOLD + 220);
    expect(end.text.length).toBeLessThan(120);
  });
});
