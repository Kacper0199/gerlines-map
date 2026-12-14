import { describe, expect, it } from "vitest";
import { type BareRule, ground, type Language } from "../src/index.ts";
import { turnOf } from "./frozen.ts";

const calls = turnOf("train-typical");

function refused(text: string, language: Language): { text: string; rule: string }[] {
  return ground(text, { language, calls }).refusals.map((refusal) => {
    if (refusal.kind === "bare_number" || refusal.kind === "wording") {
      return { text: refusal.text, rule: refusal.rule };
    }
    return refusal.kind === "reference"
      ? { text: refusal.source, rule: refusal.reason }
      : { text: "", rule: refusal.reason };
  });
}

describe("the refusal of bare numbers: prose that holds no number passes", () => {
  it.each([
    ["en", "The RE7 is late. It has passed Hamm (Westf) Hbf and is the one to Rheine."],
    ["en", "One of its stops was cancelled, and both later ones were too."],
    ["en", "No one knows the cause. The first and the last stop are on the timetable."],
    ["en", "Once it reaches Münster, a few trains wait for it."],
    ["en", "Train 17420, the RE 7, runs to Rheine as RE7."],
    ["de", "Der RE7 hat Verspätung. Ein Halt fällt aus, eine Ursache ist nicht bekannt."],
    ["de", "Beide Züge fahren, ein paar Minuten später als geplant. Achten Sie auf Ansagen."],
    ["de", "Zum ersten und letzten Halt gibt es keine Daten, ohne Zweifel."],
    ["pl", "RE7 ma opóźnienie. Jeden z przystanków odwołano, kilka innych też."],
    ["pl", "Ten pociąg jedzie do Rheine. Oba kolejne postoje są odwołane, parę minut później."],
    ["pl", "Pierwszy i ostatni przystanek są w rozkładzie, jednak brak danych."],
    ["en", "Third-party data and a single-track line, double-check it."],
    ["de", "Daten von Drittanbietern auf einer zweigleisigen Strecke."],
    ["pl", "Dane osoby trzecie na linii dwutorowej, raz jeszcze."],
    ["en", "Once it reaches Münster, it waits."],
    ["de", "Noch einmal: Er fährt."],
  ] as const)("%s: %s", (language, text) => {
    expect(refused(text, language)).toEqual([]);
  });

  it("passes a Markdown list numbered in order and refuses a list out of order", () => {
    expect(refused("Stops:\n1. Hamm\n2. Drensteinfurt\n3. Greven", "en")).toEqual([]);
    expect(refused("Stops:\n1. Hamm\n3. Greven", "en")).toEqual([{ text: "3", rule: "digits" }]);
  });
});

describe("the refusal of bare numbers: every number in the model's own words is refused", () => {
  it.each([
    ["en", "It is 62 minutes late.", "62", "digits"],
    ["en", "It is due at 17:09.", "17:09", "digits"],
    ["en", "It is the 21st of its stops.", "21st", "digits"],
    ["en", "It is sixty-two minutes late.", "sixty", "cardinal"],
    ["en", "Only one train was cancelled.", "one", "one_en"],
    ["en", "It was a minute late.", "a", "a_unit_en"],
    ["en", "It was half an hour late.", "half", "fraction"],
    ["en", "It arrives at half past five.", "half", "fraction"],
    ["en", "It was twice as punctual.", "twice", "multiple"],
    ["en", "A couple of stops were cancelled.", "couple", "couple"],
    ["en", "Not a single stop was cancelled.", "single", "single"],
    ["en", "It is the third stop.", "third", "ordinal"],
    ["en", "It arrives around midnight.", "midnight", "clock"],
    ["en", "It runs on the twenty-fifth of October.", "twenty", "cardinal"],
    ["en", "ICE 999 is late.", "999", "digits"],
    ["de", "Er hat zweiundsechzig Minuten Verspätung.", "zweiundsechzig", "compound"],
    ["de", "Nur ein Zug fiel aus.", "ein", "ein_de"],
    ["de", "Er war eine Minute zu spät.", "eine", "ein_de"],
    ["de", "Er kommt um halb sechs.", "halb", "compound"],
    ["de", "Er kam zwei bis drei Minuten später.", "zwei", "cardinal"],
    ["de", "Es ist der dritte Halt.", "dritte", "compound"],
    ["de", "Sie müssen dreimal umsteigen.", "dreimal", "compound"],
    ["de", "Kein einziger Halt fiel aus.", "einziger", "compound"],
    ["de", "Er ist doppelt so pünktlich.", "doppelt", "multiple"],
    ["de", "Die Hälfte der Halte fiel aus.", "Hälfte", "fraction"],
    ["pl", "Ma jeden przystanek odwołany.", "jeden", "jeden_pl"],
    ["pl", "Spóźnił się o minutę.", "minutę", "unit_one_pl"],
    ["pl", "Przyjedzie o siedemnastej.", "siedemnastej", "ordinal"],
    ["pl", "Odwołano kilkanaście postojów.", "kilkanaście", "cardinal"],
    ["pl", "Jest dwukrotnie bardziej punktualny.", "dwukrotnie", "multiple"],
    ["pl", "Połowa postojów była odwołana.", "Połowa", "fraction"],
    ["pl", "Przyjedzie za kwadrans.", "kwadrans", "fraction"],
    ["pl", "To czwarty przystanek.", "czwarty", "ordinal"],
    ["pl", "Ma dwóch przewoźników.", "dwóch", "cardinal"],
    ["en", "It ran only once.", "once", "once"],
    ["de", "Sie müssen einmal umsteigen.", "einmal", "once"],
    ["pl", "Jechał tylko raz.", "raz", "once"],
    ["en", "It was tenfold.", "tenfold", "multiple"],
    ["en", "It runs a day later.", "a", "a_unit_en"],
    ["en", "It took a fortnight.", "fortnight", "cardinal"],
    ["en", "It arrives at midday.", "midday", "clock"],
    ["en", "It leaves from hall IV.", "IV", "roman"],
    ["pl", "To przedostatnia stacja.", "przedostatnia", "ordinal"],
    ["de", "Es ist der vorletzte Halt.", "vorletzte", "compound"],
    ["en", "It is the penultimate stop.", "penultimate", "ordinal"],
    ["en", "It is fiv\u0435 minutes late.", "fiv\u0435", "cardinal"],
    ["en", "Every second train is late.", "second", "ordinal"],
    ["en", "It is double the delay.", "double", "multiple"],
    ["de", "Jeder zweite Zug ist spät.", "zweite", "compound"],
    ["en", "A score of trains ran.", "score", "cardinal"],
    ["de", "Sie steigen einmal um.", "einmal", "once"],
    ["en", "It is s i x t y minutes late.", "s i x t y", "cardinal"],
  ] as const)("%s: %s refuses %s", (language, text, word, rule: BareRule) => {
    expect(refused(text, language)).toContainEqual({ text: word, rule });
  });

  it("reads a number word of another language too, except where it is a common word of this one", () => {
    expect(refused("Der Zug hat seven Halte.", "de")).toEqual([
      { text: "seven", rule: "cardinal" },
    ]);
    expect(refused("Ten pociąg ma opóźnienie.", "pl")).toEqual([]);
    expect(refused("Ten trains were late.", "en")).toEqual([{ text: "Ten", rule: "cardinal" }]);
  });

  it("refuses digits of other scripts and fractions written as one character", () => {
    expect(refused("It is ٦٢ minutes late, ½ of the time.", "en").map((item) => item.rule)).toEqual(
      ["digits", "digits"],
    );
  });
});
