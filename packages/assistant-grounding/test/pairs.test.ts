import { describe, expect, it } from "vitest";
import { type GroundingContext, ground, type Language } from "../src/index.ts";
import { turnOf } from "./frozen.ts";

function reasons(text: string, context: GroundingContext): string[] {
  return ground(text, context).refusals.map((item) => ("reason" in item ? item.reason : item.kind));
}

describe("one field across rows of one table (the pair rule)", () => {
  const typo: GroundingContext = { language: "en", calls: turnOf("find-typo") };
  const station: GroundingContext = { language: "en", calls: turnOf("stats-station") };
  const line: GroundingContext = { language: "en", calls: turnOf("find-line") };

  it("adds the trains of two stations again, a sum of counts across rows", () => {
    const draft =
      "Today {{0:results.1.trainsToday}} trains stop at its main station and another {{0:results.0.trainsToday}} at Frankfurt (Main) Hbf tief, {{0:results.0.trainsToday+results.1.trainsToday}} in all.";
    const grounded = ground(draft, typo);
    expect(grounded.refusals).toEqual([]);
    const [main, deep, sum] = grounded.references.map((item) =>
      Number(item.text.replace(/,/g, "")),
    );
    expect(sum).toBe((main as number) + (deep as number));
  });

  it("writes the direction of a difference across rows for times, counts and shares", () => {
    expect(ground("{{0:results.T2.departure-results.T1.departure|cmp}}", line).answer).toBe(
      "14 minutes later",
    );
    const counts = ground("{{1:byOperator.table.0.stops-byOperator.table.1.stops|cmp}}", station);
    expect(counts.refusals).toEqual([]);
    expect(counts.answer).toMatch(/^[0-9,]+ (?:more|fewer)$|^no difference$/);
    const shares = (language: Language) =>
      ground("{{1:byOperator.table.0.punctual6Percent-byOperator.table.1.punctual6Percent|cmp}}", {
        ...station,
        language,
      }).answer;
    expect(shares("en")).toMatch(/^[0-9.]+ percentage points? (?:higher|lower)$/);
    expect(shares("de")).toMatch(/^[0-9,]+ Prozentpunkte? (?:höher|niedriger)$/);
    expect(shares("pl")).toMatch(
      /^[0-9,]+ punkt(?:u|y|ów)? procentow(?:y|e|ego|ych) (?:więcej|mniej)$/,
    );
  });

  it("refuses a difference across rows without its direction, and a sum across rows of what is not a count", () => {
    expect(reasons("{{0:results.T2.departure-results.T1.departure}}", line)).toEqual([
      "derivation_not_permitted",
    ]);
    expect(
      reasons(
        "{{1:byOperator.table.0.punctual6Percent+byOperator.table.1.punctual6Percent}}",
        station,
      ),
    ).toEqual(["derivation_not_permitted"]);
  });

  it.each([
    ["B3", "stats-network-today", "de", "{{0:byCategory.0.stops+summary.stops}}"],
    ["B4", "stats-station", "en", "{{1:byOperator.table.0.stops-byCategory.0.stops}}"],
    [
      "B5",
      "journeys-berlin-hamburg",
      "en",
      "{{2:journeys.0.durationMinutes+journeys.1.durationMinutes}}",
    ],
    [
      "B5 with cmp",
      "journeys-berlin-hamburg",
      "en",
      "{{2:journeys.0.durationMinutes+journeys.1.durationMinutes|cmp}}",
    ],
  ] as const)("keeps refusing the independent %s", (_, set, language, draft) => {
    expect(reasons(draft, { language, calls: turnOf(set) })).toEqual(["derivation_not_permitted"]);
  });
});
