import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  archiveUrl,
  detailProblem,
  detailProvenance,
  detailUrl,
  geojsonProblem,
  isWarningId,
  mapWarnings,
} from "./nina-details.ts";

const ID = "mow.DE-BW-HN-W282-20261112-001";
const fixture = (name: string): Buffer =>
  readFileSync(new URL(`../../test/fixtures/hazards/${name}`, import.meta.url));
const json = (value: unknown): Buffer => Buffer.from(JSON.stringify(value));

describe("NINA warning ids", () => {
  it("accepts the ids the map data carries", () => {
    for (const id of [
      ID,
      "mow.DE-SL-SLS-W038-20260904-000",
      "mow.DE-BY-N-SE137-20261110-166-000",
      "pol.lka_bw.2026-11-13.1",
    ]) {
      expect(isWarningId(id), id).toBe(true);
    }
  });

  it("refuses anything that could leave the detail path or the host", () => {
    for (const id of [
      "",
      "mow",
      "mow.",
      "mow./x",
      "mow.a/../../admin",
      "mow.a/b",
      "mow..x",
      "mow.a..b",
      "mow.%2e%2e",
      "mow.a?b=1",
      "mow.a#b",
      "mow.a b",
      "mow.a\\b",
      "mow.a\nb",
      "MOW.a",
      "https://evil.example/x",
      "//evil.example/x",
      "mow.ä",
      `mow.${"a".repeat(150)}`,
      7,
      null,
    ]) {
      expect(isWarningId(id), String(id)).toBe(false);
    }
  });

  it("builds the detail URL on the fixed host and path only", () => {
    expect(detailUrl(ID, ".json")).toBe(`https://warnung.bund.de/api31/warnings/${ID}.json`);
    expect(detailUrl(ID, ".geojson")).toBe(`https://warnung.bund.de/api31/warnings/${ID}.geojson`);
    expect(() => detailUrl("mow.a/../../x", ".json")).toThrow(/not a NINA warning id/);
  });

  it("derives the one archive URL a detail request may be redirected to from the same id", () => {
    expect(archiveUrl(ID, ".json")).toBe(
      `https://warnung.bund.de/api31/archive/alerts/${ID}?contentType=json`,
    );
    expect(archiveUrl(ID, ".geojson")).toBe(
      `https://warnung.bund.de/api31/archive/alerts/${ID}?contentType=geojson`,
    );
    expect(() => archiveUrl("mow.a/../x", ".json")).toThrow(/not a NINA warning id/);
  });
});

describe("mapWarnings", () => {
  it("keeps each id and version once, at its first sighting, and counts refused items", () => {
    const first = json([
      { id: ID, version: 21 },
      { id: "mow.a/../../admin", version: 21 },
      { id: "mow.DE-X-1", version: "21" },
    ]);
    const second = json([
      { id: ID, version: 21 },
      { id: ID, version: 22 },
      { id: "mow.DE-X-2", version: 19 },
    ]);
    const { warnings, refused } = mapWarnings([
      { at: 1_000, body: first },
      { at: 2_000, body: second },
      { at: 3_000, body: Buffer.from("<html>") },
    ]);
    expect(warnings).toEqual([
      { id: ID, version: 21, since: 1_000 },
      { id: ID, version: 22, since: 2_000 },
      { id: "mow.DE-X-2", version: 19, since: 2_000 },
    ]);
    expect(refused).toBe(2);
  });

  it("names the parent and the pair in the provenance", () => {
    expect(detailProvenance("nina-mowas-map", { id: ID, version: 21 })).toBe(
      `nina-mowas-map ${ID} version 21`,
    );
  });
});

describe("NINA detail checks", () => {
  it("accepts the recorded detail and its area", () => {
    expect(detailProblem(ID)(fixture(`nina-mowas-detail-${ID}.json`))).toBeNull();
    expect(geojsonProblem(fixture(`nina-mowas-detail-${ID}.geojson`))).toBeNull();
  });

  it("refuses a detail of another warning, an error page and a foreign shape", () => {
    const detail = fixture(`nina-mowas-detail-${ID}.json`);
    expect(detailProblem("mow.DE-OTHER-000")(detail)).toMatch(/another identifier/);
    expect(detailProblem(ID)(Buffer.from("<html>"))).toMatch(/not JSON/);
    expect(detailProblem(ID)(json({ identifier: ID }))).toMatch(/no info list/);
    expect(detailProblem(ID)(json([]))).toMatch(/not a JSON object/);
    expect(geojsonProblem(json({ type: "Feature" }))).toMatch(/FeatureCollection/);
    expect(geojsonProblem(json({ type: "FeatureCollection" }))).toMatch(/features/);
  });
});
