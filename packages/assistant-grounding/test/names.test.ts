import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { bareNumbers, ground, LANGUAGES, namesOf } from "../src/index.ts";
import { frozenSet, frozenSets } from "./frozen.ts";

const corpus = JSON.parse(
  gunzipSync(
    readFileSync(new URL("../../../apps/api/test/fixtures/search-corpus.json.gz", import.meta.url)),
  ).toString("utf8"),
) as {
  stations: [string, ...unknown[]][];
  operators: string[];
  places: [string, string, string, string | null, string | null, ...unknown[]][];
};

function* stringsOf(value: unknown): Generator<string> {
  if (typeof value === "string") yield value;
  else if (Array.isArray(value)) for (const item of value) yield* stringsOf(item);
  else if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) yield* stringsOf(item);
  }
}

describe("names of the results are never bare numbers", () => {
  it("passes every station, operator and place name of the search corpus alone, in all three languages", () => {
    const names = [
      ...corpus.stations.map((station) => station[0]),
      ...corpus.operators,
      ...corpus.places.flatMap((place) => [place[2], place[3], place[4]]),
    ].filter((name): name is string => typeof name === "string" && /\p{L}/u.test(name));
    expect(names.length).toBeGreaterThan(18_000);
    const refused: string[] = [];
    for (const name of names) {
      const known = namesOf([], [name]);
      for (const language of LANGUAGES) {
        if (bareNumbers(name, [], known, language).length > 0) refused.push(`${language} ${name}`);
      }
    }
    expect(refused).toEqual([]);
  }, 120_000);

  it("passes every third-party string of the frozen results, in all three languages", () => {
    for (const set of frozenSets()) {
      const calls = set.calls.map((call, number) => ({
        number,
        tool: call.tool,
        result: call.result,
      }));
      const known = namesOf(calls);
      for (const text of known.spans) {
        for (const language of LANGUAGES) {
          expect(bareNumbers(text, [], known, language), `${set.id} ${language} ${text}`).toEqual(
            [],
          );
        }
      }
    }
  });

  it("names planted into a result pass, and a number of the model does not ride inside a name", () => {
    const call = structuredClone(frozenSet("train-typical").calls[0]) as {
      tool: string;
      result: { data: { stops: { rows: unknown[][] } } };
    };
    const rows = call.result.data.stops.rows;
    (rows[2] as unknown[])[1] = "Halberstadt Hbf";
    (rows[3] as unknown[])[1] = "Drei Annen Hohne";
    (rows[4] as unknown[])[1] = "Halt 45";
    const calls = [{ number: 0, tool: call.tool, result: call.result }];
    const refused = (text: string, language: "en" | "de" | "pl" = "de") =>
      ground(text, { language, calls }).refusals.map((item) =>
        item.kind === "bare_number" ? item.text : item.kind,
      );
    expect(refused("Der RE7 hält in Halberstadt Hbf, dann in Drei Annen Hohne.")).toEqual([]);
    expect(refused("It stops at Drei Annen Hohne.", "en")).toEqual([]);
    expect(refused("Er hält in Halt 45.")).toEqual([]);
    expect(refused("Er hält in Halt 45 45 Minuten.")).toEqual(["45"]);
    expect(refused("Er hält in Halt 456.")).toEqual(["456"]);
    expect(refused("Er hält drei Minuten in Halberstadt Hbf.")).toEqual(["drei"]);
  });

  it("exempts a train or line number only with the word it stands with in the results", () => {
    const calls = [
      { number: 0, tool: "train_status", result: frozenSet("train-typical").calls[0]?.result },
    ];
    const refused = (text: string) =>
      ground(text, { language: "en", calls }).refusals.map((item) =>
        item.kind === "bare_number" ? item.text : item.kind,
      );
    expect(refused("Train 17420, the RE 7 and the RE7 17420 run to Rheine.")).toEqual([]);
    expect(refused("Trains run 24 hours a day.")).toEqual(["24", "a"]);
    expect(refused("The line 7 minutes late.")).toEqual(["7"]);
    expect(refused("The IC 17420 runs.")).toEqual(["17420"]);
  });

  it("exempts licences, their links and the sources as the results give them", () => {
    const calls = [
      { number: 0, tool: "train_status", result: frozenSet("train-typical").calls[0]?.result },
    ];
    const text =
      "The delay comes from gtfs.de realtime (free, beta) under CC-BY-SA-4.0, see https://creativecommons.org/licenses/by-sa/4.0/.";
    expect(ground(text, { language: "en", calls }).refusals).toEqual([]);
    expect([...stringsOf(calls[0]?.result)].length).toBeGreaterThan(0);
  });
});
