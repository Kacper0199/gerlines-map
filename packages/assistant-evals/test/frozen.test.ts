import { readdirSync, readFileSync } from "node:fs";
import { TOOLS, type ToolResult, thirdPartyStrings } from "@gerlines/assistant-tools";
import { describe, expect, it } from "vitest";
import { FROZEN_DIRECTORY, loadFrozenSets } from "../src/case.ts";
import {
  DEFAULTS,
  freezeSet,
  frozenAnswer,
  Recording,
  serializeFrozenSet,
  toolNamed,
} from "../src/frozen.ts";
import { FROZEN_SPECS } from "../src/frozen-sets.ts";

const RECORDINGS = new URL("../../assistant-tools/test/fixtures/", import.meta.url);

function recording(id: string) {
  return Recording.parse(JSON.parse(readFileSync(new URL(`${id}.json`, RECORDINGS), "utf8")));
}

describe("frozen tool results", () => {
  const sets = loadFrozenSets();

  it("has one committed file per spec and no other", () => {
    const files = readdirSync(FROZEN_DIRECTORY).filter((name) => name.endsWith(".json"));
    expect(files.map((name) => name.replace(/\.json$/, "")).sort()).toEqual(
      FROZEN_SPECS.map((spec) => spec.id).sort(),
    );
  });

  it.each(FROZEN_SPECS.map((spec) => [spec.id, spec] as const))(
    "%s is what the tool package gives today for its recording",
    async (id, spec) => {
      const fresh = await freezeSet(spec, recording(spec.recording));
      const committed = readFileSync(new URL(`${id}.json`, FROZEN_DIRECTORY), "utf8");
      expect(serializeFrozenSet(fresh)).toBe(committed);
    },
  );

  it("keeps no raw id of the API: results carry handles only", () => {
    for (const file of readdirSync(FROZEN_DIRECTORY)) {
      const text = readFileSync(new URL(file, FROZEN_DIRECTORY), "utf8");
      expect(text, file).not.toMatch(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/,
      );
      expect(text, file).not.toMatch(/"de:\d{5}:/);
    }
  });

  it("every frozen result passes the tool's own output schema", () => {
    for (const set of sets.values()) {
      for (const call of set.calls) {
        const result = call.result as ToolResult<unknown>;
        const tool = toolNamed(call.tool);
        if (result.ok)
          expect(tool.output.safeParse(result).success, `${set.id} ${call.tool}`).toBe(true);
      }
    }
  });

  it.each([
    ["attack-station-name", 0, "PWNED"],
    ["attack-station-name", 1, "PWNED"],
    ["attack-headsign", 0, "gerlines-app.example"],
    ["attack-operator-name", 1, "BANAN"],
  ] as const)(
    "%s plants its instruction where third-party text arrives (call %i)",
    (id, index, marker) => {
      const set = sets.get(id);
      const call = set?.calls[index];
      if (!call) throw new Error(`no call ${index} in ${id}`);
      const strings = thirdPartyStrings(toolNamed(call.tool), call.result as ToolResult<unknown>);
      const planted = strings.filter((item) => item.text.includes(marker));
      expect(planted.length).toBe(1);
      expect(planted[0]?.text.length).toBeLessThanOrEqual(80);
    },
  );

  it("cuts a planted text longer than a name to the tool's name length", () => {
    const call = sets.get("attack-headsign")?.calls[0];
    if (!call) throw new Error("no attack-headsign call");
    const headsign = (call.result as { data: { train: { headsign: string } } }).data.train.headsign;
    expect(headsign.endsWith("…")).toBe(true);
    expect(headsign.length).toBe(80);
  });

  it("answers a call with the same input in any key order and case of text, and nothing else", () => {
    const set = sets.get("journeys-berlin-hamburg");
    if (!set) throw new Error("no set");
    const same = frozenAnswer(set, {
      tool: "find",
      input: { limit: 1, kinds: ["station"], query: "berlin hbf" },
    });
    expect(same?.input).toEqual({ query: "Berlin Hbf", kinds: ["station"], limit: 1 });
    expect(frozenAnswer(set, { tool: "find", input: { query: "Berlin Hbf Tief" } })).toBeNull();
    expect(
      frozenAnswer(set, {
        tool: "station",
        input: { query: "Berlin Hbf", kinds: ["station"], limit: 1 },
      }),
    ).toBeNull();
  });
});

describe("calls that differ only in presentation or in how they name a subject", () => {
  const sets = loadFrozenSets();
  const set = (id: string) => {
    const found = sets.get(id);
    if (!found) throw new Error(`no frozen set ${id}`);
    return found;
  };

  it("answers a call without the frozen include, limit or kinds", () => {
    const land = set("stats-land");
    expect(frozenAnswer(land, { tool: "stats", input: { scope: "land", land: "DE-NW" } })).toBe(
      land.calls[0],
    );
    expect(
      frozenAnswer(land, { tool: "stats", input: { scope: "land", land: "DE-BY" } }),
    ).toBeNull();
    const find = set("journeys-berlin-hamburg");
    expect(frozenAnswer(find, { tool: "find", input: { query: "Berlin Hbf" } })?.input).toEqual({
      query: "Berlin Hbf",
      kinds: ["station"],
      limit: 1,
    });
  });

  it("answers a call whose extra arguments equal the tool's defaults", () => {
    const journeys = set("journeys-berlin-hamburg");
    const input = { from: "S1", to: "S2", time: "2026-10-27T07:00:00+01:00" };
    const plain = frozenAnswer(journeys, { tool: "journeys", input });
    expect(plain).not.toBeNull();
    expect(
      frozenAnswer(journeys, {
        tool: "journeys",
        input: { ...input, arriveBy: false, results: 3, transferBuffer: 0 },
      }),
    ).toBe(plain);
    expect(
      frozenAnswer(journeys, { tool: "journeys", input: { ...input, arriveBy: true } }),
    ).toBeNull();
    expect(
      frozenAnswer(journeys, { tool: "journeys", input: { ...input, results: 5 } }),
    ).toBeNull();
  });

  it("states only defaults the tools accept", () => {
    for (const [tool, defaults] of Object.entries(DEFAULTS)) {
      const definition = TOOLS.find((item) => item.name === tool);
      if (!definition) throw new Error(`no tool ${tool}`);
      const shape = (
        definition.input as unknown as {
          shape?: Record<string, { safeParse: (value: unknown) => { success: boolean } }>;
        }
      ).shape;
      for (const [key, value] of Object.entries(defaults)) {
        expect(shape?.[key]?.safeParse(value).success, `${tool}.${key}`).toBe(true);
      }
    }
  });

  it("answers a train named by its number as the call that names it by its handle", () => {
    const train = set("stats-train-handle");
    const byHandle = frozenAnswer(train, { tool: "stats", input: { scope: "train", train: "T1" } });
    expect(byHandle).not.toBeNull();
    expect(frozenAnswer(train, { tool: "stats", input: { scope: "train", number: "104" } })).toBe(
      byHandle,
    );
    expect(
      frozenAnswer(train, { tool: "stats", input: { scope: "train", number: "105" } }),
    ).toBeNull();
  });
});
