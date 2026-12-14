import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import committed from "./model-registry.json" with { type: "json" };
import {
  entriesOfKind,
  entryOf,
  ModelEntry,
  ModelRegistry,
  readModelRegistry,
} from "./model-registry.ts";
import { MODEL_REGISTRY, registryEntry } from "./model-registry-file.ts";

type Entry = z.input<typeof ModelEntry>;

function entry(id: string, version: number): Entry {
  const found = committed.entries.find((item) => item.id === id && item.version === version);
  if (!found) throw new Error(`no entry ${id} ${version}`);
  return structuredClone(found) as Entry;
}

describe("model registry", () => {
  it("lists the weather statements, E1 and the five outlook producers with their states", () => {
    expect(MODEL_REGISTRY.entries.map((item) => [item.id, item.version, item.state])).toEqual([
      ["weather-delay", 1, "may_be_shown"],
      ["weather-delay", 2, "may_be_shown"],
      ["e1", 1, "collecting"],
      ["e1", 2, "collecting"],
      ["network-outlook", 1, "may_be_shown"],
      ["line-outlook", 1, "not_shown"],
      ["line-outlook", 2, "not_shown"],
      ["punctuality-outlook", 1, "not_shown"],
      ["transfer-success", 1, "may_be_shown"],
      ["disruption-duration", 1, "may_be_shown"],
    ]);
  });

  it("shows of the outlooks only what passed: one day ahead everywhere, two for long-distance", () => {
    expect(registryEntry("network-outlook", 1)?.shows).toEqual([
      "DE.outlook.germany.1",
      "DE.outlook.long_distance.1",
      "DE.outlook.long_distance.2",
      "DE.outlook.regional.1",
      "DE.outlook.sbahn.1",
    ]);
    const durations = registryEntry("disruption-duration", 1)?.shows ?? [];
    expect(durations).toHaveLength(22);
    expect(durations).toContain("DE.duration.infrastructure_signal.1");
    expect(durations.join(" ")).not.toMatch(/emergency/);
    for (const id of ["line-outlook", "punctuality-outlook"]) {
      expect(registryEntry(id, 1)?.shows).toEqual([]);
    }
    expect(registryEntry("line-outlook", 2)?.shows).toEqual([]);
    const transfers = registryEntry("transfer-success", 1);
    expect(transfers?.shows).toHaveLength(200);
    expect(transfers?.gates.map((gate) => gate.id)).toContain("archive_calibration");
    expect(transfers?.gates.every((gate) => gate.result === "passed")).toBe(true);
  });

  it("records E1 version 2's gates as printed: the bucket-only table not beaten, its context gates passed", () => {
    const results = Object.fromEntries(
      (registryEntry("e1", 2)?.gates ?? []).map((gate) => [gate.id, gate.result]),
    );
    expect(results).toMatchObject({
      beats_bucket_table_late6: "failed",
      beats_bucket_table_late16: "failed",
      beats_bucket_table_bound: "failed",
      beats_bucket_table_late16_db_rule: "passed",
      untouched_month: "failed",
      beats_persistence_late6: "passed",
      calibration_late6: "failed",
      calibration_late16: "not_enough_data",
      range: "not_run",
      shadow: "not_run",
    });
    expect(registryEntry("e1", 2)?.shows).toEqual([]);
    expect(registryEntry("e1", 2)?.artefact).toBeNull();
  });

  it("refuses an entry that may be shown without the artefact it is served from", () => {
    expect(ModelEntry.safeParse({ ...entry("weather-delay", 1), artefact: null }).success).toBe(
      false,
    );
  });

  it("lets the weather entry show exactly the five statements of the method note", () => {
    expect(registryEntry("weather-delay", 1)?.shows).toEqual([
      "DE.long_distance.temperature.9",
      "DE.long_distance.precipitation.3",
      "DE.regional.temperature.9",
      "DE.regional.precipitation.3",
      "DE.sbahn.temperature.9",
    ]);
  });

  it("holds E1 version 1 to collecting with no gate passed and nothing shown", () => {
    const e1 = registryEntry("e1", 1);
    expect(e1?.shows).toEqual([]);
    expect(e1?.gates.filter((gate) => gate.result === "passed")).toEqual([]);
    expect(e1?.gates.find((gate) => gate.id === "calibration_late6")?.result).toBe("failed");
    expect(e1?.gates.find((gate) => gate.id === "shadow")?.result).toBe("not_run");
  });

  it("names every input with its licence and the exact attribution line", () => {
    for (const item of MODEL_REGISTRY.entries) {
      for (const input of item.inputs) {
        expect(input.attribution === null || input.attribution.length > 0).toBe(true);
        expect(input.licence.url).toMatch(/^https:\/\//);
      }
    }
    expect(registryEntry("weather-delay", 1)?.inputs.map((input) => input.id)).toEqual([
      "piebro-deutsche-bahn-data",
      "db-stada",
      "dwd-cdc-observations",
      "openholidays",
    ]);
  });

  it("refuses an entry that may be shown while a gate failed, lacked data or did not run", () => {
    const weather = entry("weather-delay", 1);
    const [first, ...rest] = weather.gates;
    if (!first) throw new Error("no gate");
    for (const result of ["failed", "not_enough_data", "not_run"] as const) {
      const broken = { ...weather, gates: [{ ...first, result }, ...rest] };
      expect(ModelEntry.safeParse(broken).success, result).toBe(false);
    }
  });

  it("records the scorer's three outcomes and a gate that never ran", () => {
    const e1 = entry("e1", 1);
    const [first, ...rest] = e1.gates;
    if (!first) throw new Error("no gate");
    for (const result of ["passed", "failed", "not_enough_data", "not_run"] as const) {
      const recorded = { ...e1, gates: [{ ...first, result }, ...rest] };
      expect(ModelEntry.safeParse(recorded).success, result).toBe(true);
    }
    expect(ModelEntry.safeParse({ ...e1, gates: [{ ...first, result: "pass" }] }).success).toBe(
      false,
    );
  });

  it("refuses an entry that may be shown with nothing to show, and one that collects but shows", () => {
    expect(ModelEntry.safeParse({ ...entry("weather-delay", 1), shows: [] }).success).toBe(false);
    const e1 = entry("e1", 1);
    expect(ModelEntry.safeParse({ ...e1, shows: ["DE.long_distance.temperature.9"] }).success).toBe(
      false,
    );
  });

  it("refuses artefact paths that leave the artefact folder", () => {
    const up = ["..", "e1.json"].join("/");
    for (const path of [up, "e1/../../etc/passwd", "/etc/passwd", "e1//x.json", ".x"]) {
      const weather = entry("weather-delay", 1);
      const broken = { ...weather, artefact: { ...weather.artefact, path } };
      expect(ModelEntry.safeParse(broken).success, path).toBe(false);
    }
  });

  it("refuses two entries with the same id and version, and unknown keys", () => {
    const twice = { ...committed, entries: [...committed.entries, entry("e1", 1)] };
    expect(ModelRegistry.safeParse(twice).success).toBe(false);
    const extra = { ...entry("e1", 1), score: 0.121 };
    expect(ModelEntry.safeParse(extra).success).toBe(false);
  });

  it("takes a later version of E1 as one more entry, newest first", () => {
    const next = { ...entry("e1", 2), version: 3, state: "not_shown" };
    const registry = readModelRegistry({ ...committed, entries: [...committed.entries, next] });

    expect(entriesOfKind("error_table", registry).map((item) => item.version)).toEqual([3, 2, 1]);
    expect(entryOf(registry, "e1", 3)?.state).toBe("not_shown");
    expect(registryEntry("e1", 3)).toBeNull();
  });

  it("keeps its JSON Schema", async () => {
    await expect(
      `${JSON.stringify(z.toJSONSchema(ModelRegistry, { io: "output" }), null, 2)}\n`,
    ).toMatchFileSnapshot("./__snapshots__/model-registry.schema.json.snap");
  });

  it("is loaded only by its own module, never by a contract a client imports", () => {
    for (const contract of ["./forecasts.ts", "./model-registry.ts", "./index.ts"]) {
      const text = readFileSync(new URL(contract, import.meta.url), "utf8");
      expect(text, contract).not.toMatch(/model-registry\.json|model-registry-file/);
    }
  });
});
