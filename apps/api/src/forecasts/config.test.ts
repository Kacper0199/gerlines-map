import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConfigurationError } from "../config.ts";
import { ArtefactFiles } from "./artefacts.ts";
import { forecastArtefactsDir, forecastsFromEnv } from "./config.ts";

const logger = { error: () => undefined };

describe("FORECAST_ARTEFACTS_DIR", () => {
  it("is optional, and the weather route is then not configured", () => {
    expect(forecastArtefactsDir({})).toBeUndefined();
    expect(forecastArtefactsDir({ FORECAST_ARTEFACTS_DIR: "  " })).toBeUndefined();
    expect(forecastsFromEnv({}, logger).configured).toBe(false);
  });

  it("must be an absolute path, which need not exist at start", () => {
    expect(() => forecastArtefactsDir({ FORECAST_ARTEFACTS_DIR: "data/predict" })).toThrow(
      ConfigurationError,
    );
    const absent = join(tmpdir(), "gerlines-no-such-folder");
    expect(forecastArtefactsDir({ FORECAST_ARTEFACTS_DIR: absent })).toBe(absent);
    expect(forecastsFromEnv({ FORECAST_ARTEFACTS_DIR: absent }, logger).configured).toBe(true);
  });
});

describe("the artefact folder", () => {
  it("refuses a path that leaves it, whatever the registry says", async () => {
    const outer = await mkdtemp(join(tmpdir(), "gerlines-artefacts-"));
    try {
      const root = join(outer, "served");
      await mkdir(root);
      await writeFile(join(outer, "outside.json"), "{}");
      await symlink(join(outer, "outside.json"), join(root, "linked.json"));
      await symlink(outer, join(root, "parent"));
      const files = new ArtefactFiles(root);
      const up = ["..", "outside.json"].join("/");
      for (const path of [up, "/etc/passwd", ".", "", "linked.json", "parent/outside.json"]) {
        expect(await files.read(path), path).toEqual({ kind: "invalid", why: "outside_folder" });
      }
    } finally {
      await rm(outer, { recursive: true, force: true });
    }
  });

  it("refuses a folder in place of a file, and reads a file again only when it changed", async () => {
    const root = await mkdtemp(join(tmpdir(), "gerlines-artefacts-"));
    try {
      await writeFile(join(root, "a.json"), "{}");
      await mkdir(join(root, "folder.json"));
      const files = new ArtefactFiles(root);
      expect(await files.read("folder.json")).toEqual({ kind: "invalid", why: "not_a_file" });
      const first = await files.read("a.json");
      expect(first.kind).toBe("found");
      expect(await files.read("a.json")).toBe(first);
      await writeFile(join(root, "a.json"), '{"b":1}');
      expect(await files.read("a.json")).not.toBe(first);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("must be given as an absolute path", () => {
    expect(() => new ArtefactFiles("relative")).toThrow();
  });

  it("reads a file up to its limit and refuses one byte more", async () => {
    const root = await mkdtemp(join(tmpdir(), "gerlines-artefacts-"));
    try {
      await writeFile(join(root, "four.json"), "1234");
      await writeFile(join(root, "five.json"), "12345");
      const files = new ArtefactFiles(root, 4);
      const four = await files.read("four.json");
      expect(four.kind === "found" && four.bytes.toString("utf8")).toBe("1234");
      expect(await files.read("five.json")).toEqual({ kind: "invalid", why: "too_large" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
