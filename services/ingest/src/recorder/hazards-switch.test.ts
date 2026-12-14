import { describe, expect, it } from "vitest";
import { type ConfigWarning, type Env, loadRecorderConfig } from "../env.ts";
import { HAZARD_SOURCE_IDS } from "../hazards/sources.ts";
import { silentLogger } from "../log.ts";
import { configuredSources, selectSources } from "./recorder.ts";

const hazardIds = new Set<string>(HAZARD_SOURCE_IDS);

function ids(extra: Env = {}): string[] {
  const config = loadRecorderConfig({ RECORDINGS_DIR: "/recordings", ...extra });
  return selectSources(config, silentLogger)
    .map((source) => source.id)
    .filter((id) => hazardIds.has(id));
}

describe("RECORDER_HAZARDS", () => {
  it("records the warning and water level feeds by default, since their history cannot be fetched later", () => {
    expect(ids()).toEqual([...HAZARD_SOURCE_IDS]);
    expect(ids({ RECORDER_HAZARDS: "1" })).toEqual([...HAZARD_SOURCE_IDS]);
  });

  it("turns the whole group off with 0 and leaves the rail sources alone", () => {
    const off = loadRecorderConfig({ RECORDINGS_DIR: "/recordings", RECORDER_HAZARDS: "0" });
    expect(off.hazards).toBe(false);
    expect(ids({ RECORDER_HAZARDS: "0" })).toEqual([]);
    expect(configuredSources(off).map((source) => source.id)).toContain("delfi-gtfs-rt");
  });

  it("warns once and keeps recording them for any other value, never refusing the start", () => {
    for (const value of ["yes", "off", "true", "2"]) {
      const warned: ConfigWarning[] = [];
      const config = loadRecorderConfig(
        { RECORDINGS_DIR: "/recordings", RECORDER_HAZARDS: value },
        { warn: (warning) => warned.push(warning) },
      );
      expect(config.hazards, value).toBe(true);
      expect(
        warned.map((warning) => warning.variable),
        value,
      ).toEqual(["RECORDER_HAZARDS"]);
      const recorded = selectSources(config, silentLogger).map((source) => source.id);
      expect(
        recorded.filter((id) => hazardIds.has(id)),
        value,
      ).toEqual([...HAZARD_SOURCE_IDS]);
    }
  });

  it("can still be narrowed to single feeds with RECORDER_SOURCES", () => {
    expect(ids({ RECORDER_SOURCES: "dwd-cap-warnings-de,nina-mowas-map" })).toEqual([
      "dwd-cap-warnings-de",
      "nina-mowas-map",
    ]);
  });
});
