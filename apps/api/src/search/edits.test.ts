import { describe, expect, it } from "vitest";
import { allowedEdits, editDistance, swapsOf, twoSwapsOf } from "./edits.ts";

describe("swapsOf and twoSwapsOf", () => {
  it("spells a word with one pair of neighbouring letters swapped, each spelling once", () => {
    expect(swapsOf("abcd")).toEqual(["bacd", "acbd", "abdc"]);
    expect(swapsOf("aab")).toEqual(["aba"]);
  });

  it("spells a word with two pairs swapped that do not overlap", () => {
    expect(twoSwapsOf("abcde")).toEqual(["badce", "baced", "acbed"]);
    expect(twoSwapsOf("hmabrug")).toContain("hamburg");
  });
});

describe("allowedEdits", () => {
  it("scales with the length of a typed word: none below four letters, one from four, two from six", () => {
    expect(allowedEdits("hbf")).toBe(0);
    expect(allowedEdits("kiel")).toBe(1);
    expect(allowedEdits("lipsk")).toBe(1);
    expect(allowedEdits("bayren")).toBe(2);
    expect(allowedEdits("monchengladbch")).toBe(2);
  });

  it("allows none for a number or a word with digits, so train numbers stay exact", () => {
    expect(allowedEdits("1215")).toBe(0);
    expect(allowedEdits("40458")).toBe(0);
    expect(allowedEdits("re10111")).toBe(0);
  });
});

describe("editDistance", () => {
  it("counts insertions, deletions and substitutions", () => {
    expect(editDistance("berln", "berlin", 2)).toBe(1);
    expect(editDistance("stutgart", "stuttgart", 2)).toBe(1);
    expect(editDistance("darmstat", "darmstadt", 2)).toBe(1);
    expect(editDistance("hanower", "hannover", 2)).toBe(2);
    expect(editDistance("koln", "koln", 2)).toBe(0);
  });

  it("counts a swap of two neighbouring letters as one edit", () => {
    expect(editDistance("bayren", "bayern", 2)).toBe(1);
    expect(editDistance("keil", "kiel", 1)).toBe(1);
    expect(editDistance("frankfrut", "frankfurt", 2)).toBe(1);
    expect(editDistance("hmaburg", "hamburg", 2)).toBe(1);
  });

  it("stops above the limit with limit + 1", () => {
    expect(editDistance("munich", "munchen", 2)).toBe(3);
    expect(editDistance("akwizgran", "aachen", 2)).toBe(3);
    expect(editDistance("ab", "abcdef", 1)).toBe(2);
  });
});
