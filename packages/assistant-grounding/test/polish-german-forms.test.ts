import { describe, expect, it } from "vitest";
import { ground, type RenderInput, renderValue } from "../src/index.ts";
import { turnOf } from "./frozen.ts";

function difference(value: number, unitCase: RenderInput["unitCase"] = "nom"): RenderInput {
  return { measure: "minutes", value, decimals: 0, shape: "cmp", unitCase, dataDay: null };
}

describe("Polish differences with their direction", () => {
  it("renders |cmp in the accusative by default, which reads after a verb and before później", () => {
    expect(renderValue(difference(1), "pl")).toBe("1 minutę później");
    expect(renderValue(difference(-1), "pl")).toBe("1 minutę wcześniej");
    expect(renderValue(difference(2), "pl")).toBe("2 minuty później");
    expect(renderValue(difference(5), "pl")).toBe("5 minut później");
    expect(renderValue(difference(1, "gen"), "pl")).toBe("1 minuty później");
    expect(renderValue(difference(1), "de")).toBe("1 Minute später");
  });

  it("renders the Polish example of the instruction text right at one minute too", () => {
    const calls = turnOf("train-typical");
    const grounded = ground(
      "RE7 ma {{0:delayMinutes}} opóźnienia, czyli {{0:stops.2.arrival.predicted-stops.2.arrival.scheduled|cmp}} niż według rozkładu.",
      { language: "pl", calls },
    );
    expect(grounded.refusals).toEqual([]);
    expect(grounded.answer).toMatch(/czyli 62 minuty później niż według rozkładu\.$/);
  });
});

describe("German um and Uhr with a time on another day", () => {
  const calls = turnOf("data-status");

  it("reads right in the pattern the instruction text teaches", () => {
    const grounded = ground(
      "DELFI lieferte zuletzt am {{0:sources.0.recordedAt|day}} um {{0:sources.0.recordedAt|time}} Uhr.",
      { language: "de", calls },
    );
    expect(grounded.refusals).toEqual([]);
    expect(grounded.answer).toMatch(
      /^DELFI lieferte zuletzt am \d{1,2}\. \p{L}+ um \d{2}:\d{2} Uhr\.$/u,
    );
  });

  it("refuses the time alone before Uhr, so a regeneration adds the day", () => {
    const grounded = ground("DELFI lieferte zuletzt um {{0:sources.0.recordedAt|time}} Uhr.", {
      language: "de",
      calls,
    });
    expect(grounded.refusals).toMatchObject([{ kind: "wording", rule: "time_without_date" }]);
  });
});

describe("names with a hyphen or a run of spaces", () => {
  const calls = turnOf("train-typical");
  it.each([
    "Der RE-7 hat {{0:delayMinutes}} Verspätung.",
    "Der RE 7 hat {{0:delayMinutes}} Verspätung.",
    "Der RE7  17420 hat {{0:delayMinutes}} Verspätung.",
    "Der RE7 17420 hat {{0:delayMinutes}} Verspätung.",
  ])("passes %s", (draft) => {
    expect(ground(draft, { language: "de", calls }).refusals).toEqual([]);
  });

  it("still refuses a number of the model beside the name", () => {
    expect(
      ground("Der RE-7 hat 62 Minuten Verspätung.", { language: "de", calls }).refusals,
    ).toMatchObject([{ kind: "bare_number" }]);
  });
});

describe("a category in the Polish genitive is a table lookup", () => {
  it("renders |gen of a category after a word that takes the genitive", () => {
    const calls = turnOf("journeys-berlin-hamburg");
    const grounded = ground(
      "Najszybsze są kursy {{2:journeys.0.trains.0.category|gen}}, a pierwszy to {{2:journeys.0.trains.0.category}}.",
      { language: "pl", calls },
    );
    expect(grounded.refusals).toEqual([]);
    expect(grounded.answer).toBe(
      "Najszybsze są kursy pociągu dużych prędkości, a pierwszy to pociąg dużych prędkości.",
    );
  });
});
