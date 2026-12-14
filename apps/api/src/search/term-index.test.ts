import { describe, expect, it } from "vitest";
import { TermIndex } from "./term-index.ts";

function index(): TermIndex {
  const terms = new TermIndex();
  terms.add(0, ["kiel", "hbf", "hauptbahnhof"]);
  terms.add(1, ["kiel", "kielhbf"]);
  terms.add(2, ["keila"]);
  terms.add(3, ["bayern"]);
  terms.add(4, ["barrien", "syke"]);
  terms.add(5, ["1215", "ice"]);
  terms.add(6, ["1251", "ice"]);
  terms.add(7, ["12150"]);
  return terms;
}

function docs(found: ReturnType<TermIndex["expand"]>): number[] {
  return [...new Set(found.postings.flat())].sort((a, b) => a - b);
}

describe("TermIndex", () => {
  it("finds the records holding a word, each once", () => {
    const terms = index();
    expect(docs(terms.expand("kiel", { prefix: false }))).toEqual([0, 1]);
    expect(terms.expand("hbf", { prefix: false }).size).toBe(1);
  });

  it("finds a word typed so far by its start", () => {
    expect(docs(index().expand("kie", { prefix: true }))).toEqual([0, 1]);
    expect(docs(index().expand("kie", { prefix: false }))).toEqual([]);
  });

  it("finds a word within the typos its length allows, a swap counting one", () => {
    const terms = index();
    expect(docs(terms.expand("keil", { prefix: false }))).toEqual([0, 1, 2]);
    expect(docs(terms.expand("bayren", { prefix: false }))).toEqual([3, 4]);
    expect(docs(terms.expand("bayren", { prefix: false, fuzzy: false }))).toEqual([]);
  });

  it("finds a word with two typos in it, a swap counting one", () => {
    const terms = new TermIndex();
    terms.add(0, ["dusseldorf"]);
    terms.add(1, ["stuttgart"]);
    terms.add(2, ["hamburg"]);
    terms.add(3, ["hamm"]);
    expect(docs(terms.expand("duseldrof", { prefix: false }))).toEqual([0]);
    expect(docs(terms.expand("stuttagrd", { prefix: false }))).toEqual([1]);
    expect(docs(terms.expand("hmabrug", { prefix: false }))).toEqual([2]);
    expect(terms.expand("hmabrug", { prefix: false }).postings).toHaveLength(1);
  });

  it("matches numbers exactly or by their start, never with a typo", () => {
    const terms = index();
    expect(docs(terms.expand("1215", { prefix: false }))).toEqual([5]);
    expect(docs(terms.expand("1215", { prefix: true }))).toEqual([5, 7]);
  });

  it("counts the postings it found, to pick the rarest word of a query", () => {
    const found = index().expand("ice", { prefix: false });
    expect(found.size).toBe(2);
    expect(index().expand("zzz", { prefix: true }).size).toBe(0);
  });
});
