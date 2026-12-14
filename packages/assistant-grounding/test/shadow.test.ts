import { describe, expect, it } from "vitest";
import {
  endStream,
  type GroundingContext,
  ground,
  pushChunk,
  REFUSING_RULES,
  startStream,
  WORDING_RULES,
  type Wording,
} from "../src/index.ts";
import { turnOf } from "./frozen.ts";

const station: GroundingContext = { language: "pl", calls: turnOf("stats-station") };
const month: GroundingContext = { language: "en", calls: turnOf("month-train") };

describe("the rules that judge whether words are true run in shadow (D-098)", () => {
  it("refuses only for what code decides without judging meaning", () => {
    expect([...REFUSING_RULES].sort()).toEqual(["time_without_date", "unit_after_reference"]);
    expect(Object.keys(WORDING_RULES).filter((rule) => !REFUSING_RULES.has(rule as never))).toEqual(
      ["exactly_rounded", "comparison_exact"],
    );
  });

  it.each([
    [
      station,
      "Na Köln Hbf najmniej punktualny był dziś DB Fernverkehr AG: tylko {{1:byOperator.table.O1.punctual6Percent}} przyjazdów z opóźnieniem poniżej {{1:summary.punctual6Percent|limit}}, znacznie mniej niż {{1:summary.punctual6Percent}} dla całej stacji.",
      "mniej niż 76,2%",
    ],
    [
      month,
      "In {{0:period.from|month}} the number 194 ran under {{0:groups.total}} categories, both with DB Fernverkehr AG.",
      "under 2",
    ],
    [
      { ...month, language: "de" },
      "Die Nummer 194 fuhr im {{0:period.from|month}} unter {{0:groups.total}} Kategorien, beide bei der DB Fernverkehr AG.",
      "unter 2",
    ],
  ] as const)("passes the independent correct draft and reports %#", (context, draft, text) => {
    const grounded = ground(draft, context);
    expect(grounded.ok).toBe(true);
    expect(grounded.shadow).toMatchObject([{ rule: "comparison_exact", text }]);
  });

  it("never holds streamed text for a shadow finding and reports it once", () => {
    const draft =
      "In {{0:period.from|month}} the number 194 ran under {{0:groups.total}} categories, both with DB Fernverkehr AG.";
    let state = startStream(month);
    let text = "";
    const shadow: Wording[] = [];
    for (const chunk of draft.match(/.{1,5}/gsu) ?? []) {
      const step = pushChunk(state, chunk);
      expect(step.refusals).toEqual([]);
      text += step.text;
      shadow.push(...step.shadow);
      state = step.state;
    }
    expect(text).toContain("ran under 2");
    const last = endStream(state);
    text += last.text;
    shadow.push(...last.shadow);
    expect(text).toBe(ground(draft, month).answer);
    expect(shadow.map((item) => item.rule)).toEqual(["comparison_exact"]);
  });
});
