import { describe, expect, it } from "vitest";
import { type GroundingContext, ground, UNIT_SYMBOLS, UNIT_WORDS } from "../src/index.ts";
import { turnOf } from "./frozen.ts";

function rules(text: string, context: GroundingContext): string[] {
  return ground(text, context).refusals.map((item) =>
    item.kind === "wording" ? `${item.rule}: ${item.text}` : item.kind,
  );
}

describe("a unit word right after a reference is refused", () => {
  it.each([
    [
      "en",
      "train-typical",
      "Your RE7 will make up {{0:stops.S6.forecast.stopsAhead}} minutes by Münster (Westf) Hbf.",
      "minutes",
    ],
    [
      "de",
      "train-paging",
      "Deine S1 fährt {{0:stops.S9.forecast.stopsAhead}} Minuten später als geplant.",
      "Minuten",
    ],
    [
      "en",
      "stats-station",
      "{{1:summary.observedCarried}} percent of the observations were carried over.",
      "percent",
    ],
    [
      "en",
      "stats-land",
      "Trains were on average {{0:byHour.6.cancelled}} minutes late in that hour.",
      "minutes",
    ],
  ] as const)("%s %s: %s", (language, set, text, unit) => {
    const found = rules(text, { language, calls: turnOf(set) });
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(new RegExp(`^unit_after_reference: .* ${unit}$`));
  });

  it.each([
    ["en", "train-typical", "Your RE7 is {{0:delayMinutes}} late.", "late"],
    ["de", "train-typical", "Dein RE7 hat {{0:delayMinutes}} Verspätung.", "Verspätung"],
    ["pl", "train-typical", "Twój RE7 ma {{0:delayMinutes}} opóźnienia.", "opóźnienia"],
    [
      "de",
      "train-paging",
      "Deine S1 fährt um {{0:stops.S9.departure.predicted}} Uhr ab, noch {{0:stops.S9.forecast.stopsAhead}} Halte.",
      "Uhr, Halte",
    ],
    [
      "en",
      "stats-station",
      "{{1:summary.punctual6Percent}} of arrivals were punctual, {{1:summary.cancelled}} stops were cancelled.",
      "of, stops",
    ],
    [
      "en",
      "stats-station",
      "{{1:summary.cancelled}} S-Bahn and regional stops were cancelled.",
      "S-Bahn",
    ],
    [
      "pl",
      "stats-station",
      "Odwołano {{1:summary.cancelled}} postojów, to {{1:summary.cancelledPercent}} planu.",
      "postojów, planu",
    ],
  ] as const)("%s %s passes a word that is no unit: %s (%s)", (language, set, text, _words) => {
    expect(rules(text, { language, calls: turnOf(set) })).toEqual([]);
  });

  it("takes its words from the renderer's own unit tables", () => {
    for (const word of [
      "minutes",
      "minuten",
      "minuty",
      "minut",
      "minutę",
      "stunden",
      "godzin",
      "prozent",
    ]) {
      expect(UNIT_WORDS.has(word)).toBe(true);
    }
    for (const word of ["late", "uhr", "halte", "stops", "postojów", "s-bahn", "s", "%"]) {
      expect(UNIT_WORDS.has(word)).toBe(false);
    }
    expect([...UNIT_SYMBOLS].sort()).toEqual([
      "%",
      "h",
      "km",
      "km/h",
      "kmh",
      "m",
      "min",
      "ms",
      "s",
    ]);
  });

  it("matches a symbol as written, so the S of an S-Bahn number after a time passes", () => {
    const calls = turnOf("journeys-berlin-hamburg");
    const text = "O {{2:journeys.1.departure}} S 15036 do Berlin Gesundbrunnen.";
    expect(rules(text, { language: "pl", calls })).toEqual([]);
    expect(rules("{{2:journeys.1.departure}} s", { language: "pl", calls })).toHaveLength(1);
  });

  it("refuses a percent sign written after a reference", () => {
    const calls = turnOf("stats-station");
    expect(
      rules("{{1:summary.punctual6Percent}} % were punctual.", { language: "en", calls }),
    ).toHaveLength(1);
  });
});
