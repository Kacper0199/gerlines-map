import { describe, expect, it } from "vitest";
import { nameSpans } from "../src/check.ts";
import { detectLanguage, inLanguage } from "../src/language.ts";

describe("the language of an answer", () => {
  it.each([
    ["No data.", "en"],
    ["I don't know.", "en"],
    ["Yes, it is late.", "en"],
    ["Keine Daten.", "de"],
    ["Nein.", "de"],
    ["Ja, er ist spät dran.", "de"],
    ["Brak danych.", "pl"],
    ["Nie.", "pl"],
    ["Tak, jest opóźniony.", "pl"],
    ["Tak, jest opozniony.", "pl"],
    ["Zug faellt aus.", "de"],
    ["Pociąg odwołany.", "pl"],
    ["Pociag odwolany.", "pl"],
    ["Verspätung: 62 Minuten.", "de"],
    ["Opóźnienie: 62 minuty.", "pl"],
    ["Delay: 62 minutes.", "en"],
  ] as const)("reads a short answer: %s", (text, language) => {
    expect(detectLanguage(text).language).toBe(language);
  });

  it("is not misled by German station names in an English or Polish answer", () => {
    const names = ["Frankfurt (Main) Hbf tief", "Rödermark-Ober-Roden"];
    for (const [text, language] of [
      ["Your train leaves Frankfurt (Main) Hbf tief and ends at Rödermark-Ober-Roden.", "en"],
      [
        "Twój pociąg odjeżdża z Frankfurt (Main) Hbf tief i kończy bieg w Rödermark-Ober-Roden.",
        "pl",
      ],
    ] as const) {
      expect(detectLanguage(text, nameSpans(text, names)).language).toBe(language);
    }
  });

  it("gives no language for text without any word of the three lists", () => {
    expect(detectLanguage("ICE 606, 07:37, 09:24.").language).toBeNull();
  });

  it("tells the three apart on the same sentence", () => {
    expect(
      detectLanguage("The train is 62 minutes late and the next stop is Drensteinfurt.").language,
    ).toBe("en");
    expect(
      detectLanguage("Der Zug hat 62 Minuten Verspätung und hält als Nächstes in Drensteinfurt.")
        .language,
    ).toBe("de");
    expect(
      detectLanguage("Pociąg ma 62 minuty opóźnienia i następny postój to Drensteinfurt.").language,
    ).toBe("pl");
  });
});

describe("a verdict on the question's language", () => {
  it.each([
    ["ICE 104 ran once.", "en"],
    ["Großkorbetha, Bad Kösen, Leipzig Hbf, Dresden Hbf.", "en"],
    ["Zwei Bahnhöfe passen.", "de"],
    ["Gleis 102, 17:20 Uhr.", "de"],
    ["Tor 102, 17:20.", "pl"],
    ["ICE 104 jechal raz.", "pl"],
  ] as const)(
    "too few scoring words count as the question's language: %s (%s)",
    (text, language) => {
      expect(detectLanguage(text).evidence).toBeLessThan(3);
      expect(inLanguage(detectLanguage(text), language)).toBe(true);
    },
  );

  it("calls an English sentence full of German station names English", () => {
    const text = "Wächtersbach, Würzburg Hbf, Nürnberg Hbf and Bamberg are on the slower route.";
    expect(inLanguage(detectLanguage(text), "en")).toBe(true);
    expect(inLanguage(detectLanguage(text), "de")).toBe(false);
  });

  it.each([
    ["The RE7 is 62 minutes late and the next stop is Drensteinfurt.", "de"],
    ["Der Zug hat 62 Minuten Verspätung und hält als Nächstes in Drensteinfurt.", "pl"],
    ["Pociąg ma 62 minuty opóźnienia i następny postój to Drensteinfurt.", "en"],
  ] as const)("still fails an answer in another language: %s (asked in %s)", (text, language) => {
    expect(inLanguage(detectLanguage(text), language)).toBe(false);
  });
});
