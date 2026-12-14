import { describe, expect, it } from "vitest";
import { ground, type Language } from "../src/index.ts";
import { turnOf } from "./frozen.ts";

function refused(text: string, language: Language): string[] {
  return ground(text, { language, calls: [] }).refusals.flatMap((item) =>
    item.kind === "bare_number" ? [`${item.text}: ${item.rule}`] : [],
  );
}

describe("count words of the independent drafts", () => {
  it.each([
    ["pl", "Do Kolonii jedzie tylko dwójka pociągów.", "dwójka: cardinal"],
    ["pl", "Czworo pasażerów czekało na peronie.", "Czworo: cardinal"],
    ["pl", "Na stacji staje setka pociągów.", "setka: cardinal"],
    ["pl", "Przyjechało ich setki.", "setki: cardinal"],
    ["de", "Heute fiel ein Paar Züge aus.", "Paar: couple"],
    ["de", "Er hält am übernächsten Bahnhof.", "übernächsten: relative"],
    ["de", "Die Störung begann vorgestern.", "vorgestern: relative"],
    ["pl", "Awaria zaczęła się przedwczoraj.", "przedwczoraj: relative"],
    ["en", "It stops at the station after next.", "next: relative"],
    ["en", "The fault began the day before yesterday.", "yesterday: relative"],
  ] as const)("%s: %s", (language, text, expected) => {
    expect(refused(text, language)).toEqual([expected]);
  });

  it.each([
    ["en", "It is the only one that runs today."],
    ["en", "The next train is late, and the one after it too."],
    ["en", "The fault began yesterday, before the storm."],
    ["de", "Ein paar Züge fielen aus."],
    ["de", "Der nächste Halt ist Hamm."],
    ["pl", "Kilka pociągów odwołano wczoraj."],
  ] as const)("%s passes: %s", (language, text) => {
    expect(refused(text, language)).toEqual([]);
  });

  it("adds no word of approximation or bound", () => {
    expect(refused("Rund, etwa, knapp, ungefähr, około, about, nearly.", "de")).toEqual([]);
  });

  it("finds a name written with a hyphen where the result has none (RE-7 for RE7)", () => {
    const calls = turnOf("train-typical");
    expect(
      ground("Der RE-7 hat {{0:delayMinutes}} Verspätung.", { language: "de", calls }).ok,
    ).toBe(true);
  });
});
