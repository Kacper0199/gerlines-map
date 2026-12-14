import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { resultKey } from "./golden.ts";
import { readCorpus } from "./golden-corpus.ts";
import { SearchIndex } from "./search-index.ts";

type Pin = { q: string; top: string[] };

const FIXTURES = new URL("../../test/fixtures/", import.meta.url);
const data = readCorpus(
  fileURLToPath(new URL("search-corpus.json.gz", FIXTURES)),
  fileURLToPath(new URL("search-aliases.json.gz", FIXTURES)),
);
const pinsOf = (file: string): Pin[] =>
  (JSON.parse(readFileSync(new URL(file, FIXTURES), "utf8")) as { pins: Pin[] }).pins;
const pins = pinsOf("search-exact-pins.json");
const changed = pinsOf("search-changed-pins.json");
const aliasPins = pinsOf("search-alias-pins.json");
const index = SearchIndex.of(data);
const german = new Map(data.places.map((place) => [place.id, place.names.de]));
const answers = (query: string, locale: "de" | "pl" = "de") =>
  index
    .search(query, { limit: 10, locale })
    .map((result) => resultKey(result, (id) => german.get(id) ?? id));

describe("search over the national corpus keeps today's answers to exact names", () => {
  it("pins 30 queries", () => {
    expect(pins).toHaveLength(30);
  });

  it.each(pins.map((pin) => [pin.q, pin.top] as const))("%s", (query, top) => {
    expect(answers(query).slice(0, top.length)).toEqual(top);
  });
});

describe("search keeps the answers that changed on purpose (two typos hidden)", () => {
  it.each(changed.map((pin) => [pin.q, pin.top] as const))("%s", (query, top) => {
    expect(answers(query).slice(0, 3)).toEqual(top);
  });
});

describe("a station reached through an alias gets the main-station bonus", () => {
  it.each(aliasPins.map((pin) => [pin.q, pin.top] as const))("%s", (query, top) => {
    expect(answers(query, "pl").slice(0, 3)).toEqual(top);
  });
});
