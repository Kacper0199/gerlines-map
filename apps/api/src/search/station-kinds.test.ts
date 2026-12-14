import { describe, expect, it } from "vitest";
import { withOtherForms, wordsOf } from "./fold.ts";
import { hasKind, kindQuery, nameKinds } from "./station-kinds.ts";

const kindsOf = (...names: string[]) =>
  nameKinds(
    names.map((name) => withOtherForms(wordsOf(name))),
    false,
  );
const abroadKindsOf = (name: string) => nameKinds([withOtherForms(wordsOf(name))], true);

describe("station-type words", () => {
  it("finds the longest type word anywhere in the query, with the words beside it", () => {
    expect(kindQuery(wordsOf("Cologne Central Station"))).toEqual({
      kind: "main",
      rest: ["cologne"],
      native: false,
    });
    expect(kindQuery(wordsOf("Kolonia dworzec główny"))).toEqual({
      kind: "main",
      rest: ["kolonia"],
      native: false,
    });
    expect(kindQuery(wordsOf("lotnisko Monachium"))).toEqual({
      kind: "airport",
      rest: ["monachium"],
      native: false,
    });
    expect(kindQuery(wordsOf("Berlin dworzec"))).toEqual({
      kind: "any",
      rest: ["berlin"],
      native: false,
    });
    expect(kindQuery(wordsOf("Köln Hbf"))).toEqual({ kind: "main", rest: ["koln"], native: true });
    expect(kindQuery(wordsOf("Frankfurt Flughafen"))?.native).toBe(true);
  });

  it("reads no type word in a query that is only one or holds none", () => {
    expect(kindQuery(wordsOf("Airport"))).toBeNull();
    expect(kindQuery(wordsOf("Hauptbahnhof"))).toBeNull();
    expect(kindQuery(wordsOf("Stationsweg"))).toBeNull();
    expect(kindQuery(wordsOf("Praha"))).toBeNull();
  });

  it("marks main and airport stations by the words of their names, in Germany and abroad", () => {
    expect(hasKind(kindsOf("Köln Hbf"), "main")).toBe(true);
    expect(hasKind(kindsOf("Praha hlavni nadrazi"), "main")).toBe(true);
    expect(hasKind(kindsOf("Praha hl.n."), "main")).toBe(true);
    expect(hasKind(kindsOf("Krakow Glowny"), "main")).toBe(true);
    expect(hasKind(abroadKindsOf("Zürich HB"), "main")).toBe(true);
    expect(hasKind(kindsOf("Isernhagen HB"), "main")).toBe(false);
    expect(hasKind(kindsOf("Köln Messe/Deutz"), "main")).toBe(false);
    expect(hasKind(kindsOf("Frankfurt (Main) Flughafen Fernbahnhof"), "airport")).toBe(true);
    expect(hasKind(kindsOf("Brussels Airport - Zaventem"), "airport")).toBe(true);
    expect(hasKind(kindsOf("Langenhagen", "Hannover-Flughafen"), "airport")).toBe(true);
    expect(hasKind(kindsOf("Köln Hbf"), "airport")).toBe(false);
    expect(hasKind(kindsOf("Köln Messe/Deutz"), "any")).toBe(true);
  });
});
