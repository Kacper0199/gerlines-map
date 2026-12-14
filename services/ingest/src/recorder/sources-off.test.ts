import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Env, loadRecorderConfig } from "../env.ts";
import { HAZARD_SOURCE_IDS } from "../hazards/sources.ts";
import type { Logger } from "../log.ts";
import { formatStatus, recorderStatus } from "../status.ts";
import { configuredSources, looksLikeSourceId, selectSources, sourcesOff } from "./recorder.ts";

const NEW_IN_WP_12_1C = [
  "nina-mowas-details",
  "nina-police-details",
  "dwd-cap-diff-listing",
  "dwd-cap-diff",
  "dwd-obs-precipitation-now",
  "dwd-obs-gust-now",
  "dwd-obs-wind-now",
  "dwd-obs-temperature-now",
];

function select(extra: Env, logged: string[] = []): string[] {
  const config = loadRecorderConfig({ RECORDINGS_DIR: "/recordings", ...extra });
  const logger: Logger = {
    log: (_level, message, fields) => logged.push(`${message} ${String(fields?.source)}`),
  };
  return selectSources(config, logger).map((source) => source.id);
}

describe("RECORDER_SOURCES_OFF", () => {
  it("starts every configured source when it is empty or unset", () => {
    expect(select({})).toEqual(select({ RECORDER_SOURCES_OFF: " " }));
    expect(select({})).toEqual(expect.arrayContaining([...HAZARD_SOURCE_IDS, "delfi-gtfs-rt"]));
  });

  it("leaves out the listed sources, here the eight of WP-12.1c, and logs each", () => {
    const logged: string[] = [];
    const ids = select({ RECORDER_SOURCES_OFF: ` ${NEW_IN_WP_12_1C.join(" , ")} ` }, logged);
    for (const id of NEW_IN_WP_12_1C) expect(ids, id).not.toContain(id);
    expect(ids).toEqual(
      expect.arrayContaining(["dwd-cap-warnings-de", "nina-mowas-map", "delfi-gtfs-rt"]),
    );
    expect(logged.filter((line) => line.startsWith("source switched off"))).toHaveLength(8);
  });

  it("starts with an unknown id, warns once and shows it in status (a typo must not keep the recorder down)", async () => {
    const logged: string[] = [];
    const ids = select({ RECORDER_SOURCES_OFF: "dwd-cap-diff,dwd-obs-snow-now" }, logged);
    expect(ids).not.toContain("dwd-cap-diff");
    expect(ids).toContain("dwd-obs-wind-now");
    expect(logged).toContain("RECORDER_SOURCES_OFF names unknown source ids, ignored undefined");
    const config = loadRecorderConfig({
      RECORDINGS_DIR: "/recordings",
      RECORDER_SOURCES_OFF: "dwd-cap-diff,dwd-obs-snow-now",
    });
    expect(sourcesOff(config)).toEqual({
      known: ["dwd-cap-diff"],
      unknown: ["dwd-obs-snow-now"],
      notSourceIds: 0,
    });
    const root = await mkdtemp(join(tmpdir(), "gerlines-off-"));
    try {
      const status = await recorderStatus(root, [], Date.now(), 1, sourcesOff(config));
      expect(formatStatus(status)).toContain(
        "RECORDER_SOURCES_OFF names unknown ids, ignored: dwd-obs-snow-now",
      );
      expect(formatStatus(status)).toContain("switched off (RECORDER_SOURCES_OFF): dwd-cap-diff");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("never shows a value that is not a source id, such as a pasted URL or key: it counts them", async () => {
    const key = "0123456789abcdef0123456789abcdef";
    const url = `postgres://gerlines:${key}@db:5432/gerlines`;
    const value = `dwd-cap-diff,${url},${key},dwd-obs-snow-now,sk-${key}`;
    const logged: { message: string; fields: unknown }[] = [];
    const config = loadRecorderConfig({
      RECORDINGS_DIR: "/recordings",
      RECORDER_SOURCES_OFF: value,
    });
    selectSources(config, { log: (_level, message, fields) => logged.push({ message, fields }) });
    expect(sourcesOff(config)).toEqual({
      known: ["dwd-cap-diff"],
      unknown: ["dwd-obs-snow-now"],
      notSourceIds: 3,
    });
    for (const source of configuredSources(
      loadRecorderConfig({
        RECORDINGS_DIR: "/recordings",
        RECORDER_DB_APIS: "1",
        DB_CLIENT_ID: key,
        DB_API_KEY: key,
      }),
    )) {
      expect(looksLikeSourceId(source.id), source.id).toBe(true);
    }
    const warning = logged.find((line) => line.message.startsWith("RECORDER_SOURCES_OFF names"));
    expect(warning?.fields).toEqual({ unknown: ["dwd-obs-snow-now"], notSourceIds: 3 });
    const root = await mkdtemp(join(tmpdir(), "gerlines-off-"));
    try {
      const status = await recorderStatus(root, [], Date.now(), 1, sourcesOff(config));
      const text = formatStatus(status);
      expect(text).toContain(
        "RECORDER_SOURCES_OFF names unknown ids, ignored: dwd-obs-snow-now; and 3 values that are not source ids",
      );
      for (const shown of [JSON.stringify(logged), JSON.stringify(status), text]) {
        expect(shown).not.toContain(key);
        expect(shown).not.toContain("postgres://");
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("knows every source id, so the rollback list stays valid beside RECORDER_HAZARDS=0", () => {
    const logged: string[] = [];
    const config = { RECORDER_HAZARDS: "0", RECORDER_SOURCES_OFF: NEW_IN_WP_12_1C.join(",") };
    const ids = select(config, logged);
    expect(ids).toContain("delfi-gtfs-rt");
    expect(logged.some((line) => line.startsWith("RECORDER_SOURCES_OFF names unknown"))).toBe(
      false,
    );
    expect(
      sourcesOff(loadRecorderConfig({ RECORDINGS_DIR: "/recordings", ...config })).unknown,
    ).toEqual([]);
  });

  it("works beside RECORDER_SOURCES", () => {
    expect(
      select({
        RECORDER_SOURCES: "nina-mowas-map,nina-mowas-details",
        RECORDER_SOURCES_OFF: "nina-mowas-details",
      }),
    ).toEqual(["nina-mowas-map"]);
  });
});
