import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ground, INSTRUCTIONS, type Language } from "../src/index.ts";
import { frozenSet } from "./frozen.ts";

const measured = JSON.parse(
  readFileSync(new URL("../measurements/tokens.json", import.meta.url), "utf8"),
) as {
  instructions: Record<string, Record<string, { characters: number; tokens: number }>>;
};

describe("the instruction text for a model", () => {
  it("is measured in tokens as it stands now", () => {
    for (const tokenizer of ["o200k_base", "cl100k_base", "qwen3"]) {
      for (const item of INSTRUCTIONS) {
        expect(
          measured.instructions[tokenizer]?.[item.id]?.characters,
          `${tokenizer} ${item.id}`,
        ).toBe(item.text.length);
      }
    }
  });

  it("has examples that ground without a refusal on the frozen results they name", () => {
    const train = frozenSet("train-typical").calls[0];
    const stats = frozenSet("stats-network-today").calls[0];
    const journeys = frozenSet("journeys-berlin-hamburg").calls.find(
      (call) => call.tool === "journeys",
    );
    const calls = [train, stats, journeys].map((call, number) => ({
      number,
      tool: call?.tool ?? "",
      result: call?.result,
    }));
    const lines = (INSTRUCTIONS.find((item) => item.id === "examples")?.text ?? "")
      .split("\n")
      .filter((line) => line.startsWith("- "));
    const languages: Language[] = ["en", "de", "pl", "en", "de", "pl"];
    expect(lines.length).toBe(languages.length);
    const answers = lines.map((line, index) => {
      const grounded = ground(line.slice(2), { language: languages[index] as Language, calls });
      expect(grounded.refusals, line).toEqual([]);
      return grounded.answer;
    });
    expect(answers).toEqual([
      "The RE7 is 62 minutes late. It is due at Drensteinfurt at 17:09 instead of 16:07, platform 1.",
      "Der RE7 hat 62 Minuten Verspätung und erreicht Drensteinfurt um 17:09 Uhr.",
      "RE7 ma 62 minuty opóźnienia, do Drensteinfurtu przyjedzie o 17:09, czyli 62 minuty później niż według rozkładu.",
      "89.6% of arrivals were less than 6 minutes late, and 9,591 of 320,732 stops were cancelled, a share of 3.0%.",
      "Im Schnitt kamen die Züge 2 Minuten zu spät, der Median lag bei 0,0 Minuten.",
      "Najszybszy jest pociąg dużych prędkości 606: odjeżdża o 07:37 z peronu 6, podróż trwa 1 godzinę 47 minut.",
    ]);
  });
});
