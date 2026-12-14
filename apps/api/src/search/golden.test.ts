import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { GOLDEN_TOP, goldenReport, readGolden, scoreGolden } from "./golden.ts";
import { readCorpus } from "./golden-corpus.ts";
import { SearchIndex } from "./search-index.ts";

const TOP3_AT_LEAST = 0.95;
/**
 * The queries whose expected answer is not in the top three, each for a known reason: Freibrug and
 * Frankfrut follow the order of the exact query (stations before the place), Kehl and Zeil are one
 * typo from Keil too and busier than Kiel, Saarbrücken (rank 1) gets no completion. A new miss, or
 * one of these turning into a hit, fails the test, so a broken rule cannot hide in the percentage.
 */
const KNOWN_MISSES = ["Freibrug", "Keil", "Frankfrut", "Saarbr"];
/** Queries answered first today (WP-13.4); fewer means a rule now ranks worse. */
const TOP1_AT_LEAST = 243;
/**
 * The alias queries whose town is not in the top three (WP-13.5): Reichenbach (Oberlausitz) is the
 * English label with its disambiguation part, which the alias rules remove; what is left,
 * Reichenbach, is part of the German name Reichenbach/O.L. and dropped, so the words Oberlausitz
 * match nothing. The station Reichenbach/OL is still the first answer.
 */
const KNOWN_ALIAS_MISSES = ["Reichenbach (Oberlausitz)"];
/** Alias queries answered first with the aliases of 2026-11-13 (33 of the first 60 before them). */
const ALIAS_TOP1_AT_LEAST = 71;
/** The exonym probe gates at 90 % since the table of towns abroad, 12 of 20 before it. */
const EXONYMS_TOP3_AT_LEAST = 0.9;
/**
 * Gryfia, a Polish name of Greifswald, is neither a label nor an alias of the town in Wikidata
 * (inputs of 2026-11-13), and search takes names only from a named source.
 */
const KNOWN_EXONYM_MISSES = ["Gryfia"];
/** Exonym queries answered first with the towns abroad of 2026-11-18. */
const EXONYMS_TOP1_AT_LEAST = 17;
/** Held-out queries not in the top three. */
const KNOWN_HELD_OUT_MISSES: readonly string[] = [];
const FIXTURES = new URL("../../test/fixtures/", import.meta.url);
const data = readCorpus(
  fileURLToPath(new URL("search-corpus.json.gz", FIXTURES)),
  fileURLToPath(new URL("search-aliases.json.gz", FIXTURES)),
);
const golden = readGolden(fileURLToPath(new URL("search-golden.json", FIXTURES)));
const index = SearchIndex.of(data);
const search = (query: { q: string; locale: "en" | "de" | "pl" }) =>
  index.search(query.q, { limit: 10, locale: query.locale });

describe("golden queries over the national corpus", () => {
  it("holds at least 150 queries in English, German and Polish", () => {
    expect(golden.queries.length).toBeGreaterThanOrEqual(150);
    expect(new Set(golden.queries.map((query) => query.locale))).toEqual(
      new Set(["en", "de", "pl"]),
    );
  });

  it(`answers at least ${TOP3_AT_LEAST * 100} % of them with the expected result in the top three`, () => {
    const score = scoreGolden(golden.queries, data, search);
    process.stdout.write(`golden: ${goldenReport(score)}\n`);
    expect(score.top3 / score.total, goldenReport(score)).toBeGreaterThanOrEqual(TOP3_AT_LEAST);
    const misses = score.rows.filter((row) => row.rank === 0 || row.rank > GOLDEN_TOP);
    expect(
      misses.map((row) => row.query.q),
      goldenReport(score),
    ).toEqual(KNOWN_MISSES);
    expect(score.top1, goldenReport(score)).toBeGreaterThanOrEqual(TOP1_AT_LEAST);
  });

  it("answers the seeded alias sample, the ten named exonyms and 14 official long names", () => {
    const score = scoreGolden(golden.aliases, data, search);
    process.stdout.write(`aliases: ${goldenReport(score)}\n`);
    expect(score.total).toBe(74);
    const misses = score.rows.filter((row) => row.rank === 0 || row.rank > GOLDEN_TOP);
    expect(
      misses.map((row) => row.query.q),
      goldenReport(score),
    ).toEqual(KNOWN_ALIAS_MISSES);
    expect(score.top1, goldenReport(score)).toBeGreaterThanOrEqual(ALIAS_TOP1_AT_LEAST);
  });

  it(`answers at least ${EXONYMS_TOP3_AT_LEAST * 100} % of the exonym probe in the top three`, () => {
    const score = scoreGolden(golden.exonyms, data, search);
    process.stdout.write(`exonyms: ${goldenReport(score)}\n`);
    expect(score.total).toBe(20);
    expect(score.top3 / score.total, goldenReport(score)).toBeGreaterThanOrEqual(
      EXONYMS_TOP3_AT_LEAST,
    );
    const misses = score.rows.filter((row) => row.rank === 0 || row.rank > GOLDEN_TOP);
    expect(
      misses.map((row) => row.query.q),
      goldenReport(score),
    ).toEqual(KNOWN_EXONYM_MISSES);
    expect(score.top1, goldenReport(score)).toBeGreaterThanOrEqual(EXONYMS_TOP1_AT_LEAST);
  });

  it("keeps a town in Germany ahead of a town abroad whose label folds like its name", () => {
    const top = (q: string, locale: "en" | "de" | "pl") =>
      scoreGolden([{ q, locale, expect: "", tags: [] }], data, search).rows[0]?.top.slice(0, 3);
    expect(top("Karlsbad", "de")).toEqual([
      "place:Karlsbad",
      "station:Karlsbad Ittersbach",
      "station:Karlsbad Ittersbach Industrie",
    ]);
    expect(top("Reichenberg", "de")).toEqual([
      "place:Reichenberg",
      "place:Reichenberg",
      "station:Reichenberg (Unterfr)",
    ]);
    expect(top("Rom", "de")).toEqual([
      "place:Rom",
      "station:Rommelshausen",
      "station:Rommerskirchen",
    ]);
    expect(top("Wieden", "pl")).toEqual([
      "place:Wieden",
      "place:Wiedenborstel",
      "place:Wiedensahl",
    ]);
    expect(top("Wiedeń", "pl")?.slice(0, 2)).toEqual(["place:Wieden", "station:Wien Hbf"]);
    expect(top("Strasburg", "pl")?.[0]).toBe("station:Strasburg");
  });

  it("asks for the stations of a station-type word without typos, the named town's own", () => {
    const top = (q: string) =>
      scoreGolden([{ q, locale: "en", expect: "", tags: [] }], data, search).rows[0]?.top;
    expect(top("Hamburg Main Station")).toEqual(["station:Hamburg Hbf"]);
    expect(top("Rome Central Station")).toEqual(["station:Roma Tiburtina"]);
    expect(top("Cologne Airport")?.[0]).toBe("station:Flughafen Köln/Bonn");
  });

  it(`answers at least ${EXONYMS_TOP3_AT_LEAST * 100} % of the held-out group, and misses its known gaps`, () => {
    const score = scoreGolden(golden.heldOut, data, search);
    process.stdout.write(`held out: ${goldenReport(score)}\n`);
    expect(score.total).toBeGreaterThanOrEqual(15);
    expect(score.top3 / score.total, goldenReport(score)).toBeGreaterThanOrEqual(
      EXONYMS_TOP3_AT_LEAST,
    );
    const misses = score.rows.filter((row) => row.rank === 0 || row.rank > GOLDEN_TOP);
    expect(
      misses.map((row) => row.query.q),
      goldenReport(score),
    ).toEqual(KNOWN_HELD_OUT_MISSES);
    const gaps = scoreGolden(golden.heldOutGaps, data, search);
    process.stdout.write(`held-out gaps: ${goldenReport(gaps)}\n`);
    expect(gaps.top3, goldenReport(gaps)).toBe(0);
  });
});
