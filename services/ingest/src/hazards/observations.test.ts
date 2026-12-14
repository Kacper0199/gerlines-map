import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MAX_OBSERVATION_SITES,
  OBSERVATION_GROUPS,
  OBSERVATION_REQUESTS_PER_DAY,
  observationPlanner,
  observationProblem,
  observationUrl,
  readSiteList,
  SITE_LIST_FORMAT,
  SITE_LIST_PATH,
} from "./observations.ts";

const fixture = (name: string): Buffer =>
  readFileSync(new URL(`../../test/fixtures/hazards/${name}`, import.meta.url));

function list(groups: Record<string, string[]>, extra: Record<string, unknown> = {}) {
  return {
    format: SITE_LIST_FORMAT,
    producedAt: "2026-11-13T00:30:00Z",
    source: "test",
    groups,
    ...extra,
  };
}

const UP = "..";

const sites = (count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => String(from + index).padStart(5, "0"));

describe("the observation site list", () => {
  let seed = "";

  beforeEach(async () => {
    seed = await mkdtemp(join(tmpdir(), "gerlines-sites-"));
  });

  afterEach(async () => {
    await rm(seed, { recursive: true, force: true });
  });

  async function write(value: unknown): Promise<void> {
    const path = join(seed, SITE_LIST_PATH);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, typeof value === "string" ? value : JSON.stringify(value));
  }

  it("is not configured without a seed folder or a list, and never falls back to every site", async () => {
    expect(await readSiteList(null)).toEqual({
      problem: "not configured: RECORDER_SEED_DIR is not set",
    });
    expect(await readSiteList(seed)).toEqual({
      problem: `not configured: no site list at ${SITE_LIST_PATH} in the seed folder`,
    });
    const plan = await observationPlanner("temperature", seed)({ root: seed, now: 0 });
    expect(plan.items).toEqual([]);
    expect(plan.problem).toMatch(/^not configured/);
  });

  it("refuses a list that is not JSON, in another format, with a bad id, a repeat or no site", async () => {
    const good = { temperature: ["00433"], precipitation: [], wind: [], gust: [] };
    const cases: [unknown, RegExp][] = [
      ["{", /not JSON/],
      [{ ...list(good), format: "other/1" }, /format/],
      [list(good, { producedAt: 5 }), /when and from what/],
      [list({ ...good, wind: undefined } as never), /no wind list/],
      [list({ ...good, gust: ["433"] }), /not a 5-digit/],
      [list({ ...good, gust: [`${UP}/${UP}/x`] }), /not a 5-digit/],
      [list({ ...good, temperature: ["00433", "00433"] }), /repeats/],
      [list({ temperature: [], precipitation: [], wind: [], gust: [] }), /names no site/],
    ];
    for (const [value, problem] of cases) {
      await write(value);
      const read = await readSiteList(seed);
      expect("problem" in read ? read.problem : "", String(problem)).toMatch(problem);
    }
  });

  it("refuses a list too large for four sweeps a day within the request budget", async () => {
    expect(MAX_OBSERVATION_SITES).toBe(2_500);
    await write(
      list({
        temperature: sites(1_000),
        precipitation: sites(1_000, 10_000),
        wind: sites(300, 20_000),
        gust: sites(201, 30_000),
      }),
    );
    const read = await readSiteList(seed);
    expect("problem" in read ? read.problem : "").toMatch(/2501 sites, more than the 2500/);
  });

  it("plans every site of its group once, whatever the other groups hold", async () => {
    await write(
      list({
        temperature: ["00433", "00003"],
        precipitation: sites(6),
        wind: ["00433"],
        gust: ["00433"],
      }),
    );
    const counts: number[] = [];
    for (const group of OBSERVATION_GROUPS) {
      const plan = await observationPlanner(group, seed)({ root: seed, now: 0 });
      expect(plan.problem, group).toBeNull();
      counts.push(plan.items.length);
      if (group === "temperature") {
        expect(plan.items.map((item) => item.url)).toEqual([
          observationUrl("temperature", "00003"),
          observationUrl("temperature", "00433"),
        ]);
      }
    }
    expect(counts).toEqual([2, 6, 1, 1]);
    expect(OBSERVATION_REQUESTS_PER_DAY).toBe(10_000);
  });
});

describe("observation files", () => {
  it("names the DWD 10-minute now file of each group", () => {
    const base =
      "https://opendata.dwd.de/climate_environment/CDC/observations_germany/climate/10_minutes";
    expect(OBSERVATION_GROUPS.map((group) => observationUrl(group, "00433"))).toEqual([
      `${base}/air_temperature/now/10minutenwerte_TU_00433_now.zip`,
      `${base}/precipitation/now/10minutenwerte_nieder_00433_now.zip`,
      `${base}/wind/now/10minutenwerte_wind_00433_now.zip`,
      `${base}/extreme_wind/now/10minutenwerte_extrema_wind_00433_now.zip`,
    ]);
    expect(() => observationUrl("wind", `${UP}/x`)).toThrow(/not a DWD site id/);
  });

  it("accepts the recorded file of each group only for its own site and group", () => {
    const files = { temperature: "tu", precipitation: "rr", wind: "ff", gust: "fx" } as const;
    for (const group of OBSERVATION_GROUPS) {
      const body = fixture(`dwd-obs-${files[group]}-00433-now.zip`);
      expect(observationProblem(group, "00433")(body), group).toBeNull();
      expect(observationProblem(group, "00434")(body), group).toMatch(/product file of site 00434/);
    }
    expect(observationProblem("wind", "00433")(fixture("dwd-obs-fx-00433-now.zip"))).toMatch(
      /product file/,
    );
    expect(observationProblem("wind", "00433")(Buffer.from("<html>"))).toMatch(/not a zip/);
  });
});
