import { ObjectsPart } from "@gerlines/assistant-contract";
import type { LedgerEntry } from "@gerlines/assistant-tools";
import { describe, expect, it } from "vitest";
import { objectsChunk } from "../src/objects.ts";

const TRAIN = "a71885b8-9134-56c1-b5ff-cfc38ab87335";
const MUC = "0b8c5f33-1d2e-4c55-9a0e-6f1c2d3e4a51";
const HAM = "1c9d6a44-2e3f-4d66-8b1f-7a2d3e4f5b62";

const entries: LedgerEntry[] = [
  { kind: "train", handle: "T1", id: TRAIN, label: "ICE 788", number: "788", category: "hsr" },
  { kind: "station", handle: "S1", id: MUC, label: "München Hbf", stopId: null },
  { kind: "station", handle: "S2", id: HAM, label: "Hamburg Hbf", stopId: null },
  { kind: "train", handle: "T2", id: "2d0e7b55-3f40-4e77-9c2a-8b3e4f5a6c73", label: "4711" },
  {
    kind: "line",
    handle: "L1",
    id: "line:re7:db",
    label: "RE7 DB Regio NRW",
    line: "RE7",
    category: "rfast",
    operatorId: "db-regio",
  },
];

const TEXT =
  "The most delayed ICE is ICE 788 from München Hbf to Hamburg Hbf. Train 4711 is fine. The RE 7 runs, and Hamburg Hbf waits.";

function itemsOf(chunk: ReturnType<typeof objectsChunk>) {
  if (chunk === null || chunk.type !== "data-objects") throw new Error("no objects part");
  return ObjectsPart.parse(chunk.data).items;
}

describe("the objects an answer names", () => {
  it("marks every train, station and line of the ledger where its name stands in the text", () => {
    const items = itemsOf(objectsChunk(TEXT, entries, [], "en"));
    const spans = items.map((item) => [
      item.kind,
      item.at?.text,
      TEXT.slice(item.at?.start, item.at?.end),
    ]);
    expect(spans).toEqual([
      ["train", "ICE 788", "ICE 788"],
      ["station", "München Hbf", "München Hbf"],
      ["station", "Hamburg Hbf", "Hamburg Hbf"],
      ["line", "RE 7", "RE 7"],
      ["station", "Hamburg Hbf", "Hamburg Hbf"],
    ]);
    expect(items[0]).toMatchObject({ id: TRAIN, label: "ICE 788" });
  });

  it("never marks a name of digits alone, nor a name inside a longer one", () => {
    const items = itemsOf(
      objectsChunk(
        "Hamburg Hbf (tief) is not Hamburg Hbf.",
        [
          ...entries,
          {
            kind: "station",
            handle: "S3",
            id: "x-tief",
            label: "Hamburg Hbf (tief)",
            stopId: null,
          },
        ],
        [],
        "en",
      ),
    );
    expect(items.map((item) => [item.id, item.at?.start])).toEqual([
      ["x-tief", 0],
      [HAM, 26],
    ]);
    expect(
      itemsOf(objectsChunk(TEXT, entries, [], "en")).some((item) => item.label === "4711"),
    ).toBe(false);
  });

  it("finds a train known by its number under its product or the train word of the language", () => {
    const run: LedgerEntry = {
      kind: "train",
      handle: "T3",
      id: "run-17420",
      label: "17420",
      number: "17420",
      category: "rfast",
    };
    const en = itemsOf(objectsChunk("RE 17420 is late, train 17420 again.", [run], [], "en"));
    expect(en.map((item) => item.at?.text)).toEqual(["RE 17420", "train 17420"]);
    const de = itemsOf(objectsChunk("Der Zug 17420 ist spät.", [run], [], "de"));
    expect(de.map((item) => item.at?.text)).toEqual(["Zug 17420"]);
    expect(objectsChunk("17420 is late.", [run], [], "en")).toBeNull();
  });

  it("leaves a name that two entries share unmarked, and lets no shorter name take its place", () => {
    const runs: LedgerEntry[] = [
      { kind: "train", handle: "T1", id: "re5-a", label: "RE5", category: "rfast" },
      { kind: "train", handle: "T2", id: "re5-b", label: "RE 5", category: "rfast" },
      { kind: "train", handle: "T3", id: "rb24", label: "RB24", category: "reg" },
    ];
    const items = itemsOf(objectsChunk("RE5 to Koblenz, RB24 to Kall.", runs, [], "en"));
    expect(items.map((item) => [item.id, item.at?.text])).toEqual([["rb24", "RB24"]]);
  });

  it("counts offsets in UTF-16 units through Polish and German letters", () => {
    const text = "Pociąg ICE 788 jedzie z München Hbf, żółw.";
    const items = itemsOf(objectsChunk(text, entries, [], "pl"));
    for (const item of items) expect(text.slice(item.at?.start, item.at?.end)).toBe(item.at?.text);
    expect(items.map((item) => item.at?.text)).toEqual(["ICE 788", "München Hbf"]);
  });

  it("adds the statistics a stats result came from, without a place in the text", () => {
    const calls = [
      { number: 0, tool: "stats", result: { ok: true, data: { scope: "network" } } },
      {
        number: 1,
        tool: "stats",
        result: {
          ok: true,
          data: { scope: "land", subject: { land: { code: "DE-BY", name: "Bayern" } } },
        },
      },
      {
        number: 2,
        tool: "stats",
        result: { ok: true, data: { scope: "station", subject: { station: { station: "S1" } } } },
      },
      { number: 3, tool: "stats", result: { ok: false } },
    ];
    const stats = itemsOf(objectsChunk("Punctual.", entries, calls, "en")).filter(
      (item) => item.kind === "stat",
    );
    expect(stats).toEqual([
      { kind: "stat", id: "network", label: "Statistics of Germany", at: null },
      { kind: "stat", id: "land:DE-BY", label: "Statistics of Bayern", at: null },
      { kind: "stat", id: `station:${MUC}`, label: "Statistics of München Hbf", at: null },
    ]);
  });

  it("gives no part when the answer names nothing", () => {
    expect(objectsChunk("Nothing here.", [], [], "de")).toBeNull();
  });
});
