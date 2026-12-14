import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSiteList, SITE_LIST_PATH } from "./observations.ts";
import { siteList, writeSiteList } from "./site-list.ts";

describe("the observation site list export", () => {
  let seed = "";

  beforeEach(async () => {
    seed = await mkdtemp(join(tmpdir(), "gerlines-site-list-"));
  });

  afterEach(async () => {
    await rm(seed, { recursive: true, force: true });
  });

  it("writes the sites of each group as 5-digit ids that the recorder reads back unchanged", async () => {
    const list = siteList(
      [
        { parameter_group: "gust", site_id: 433 },
        { parameter_group: "precipitation", site_id: 3 },
        { parameter_group: "precipitation", site_id: 15_207 },
        { parameter_group: "temperature", site_id: 1_550 },
        { parameter_group: "wind", site_id: 433 },
      ],
      "2026-11-13T00:30:00.000Z",
      "stop_place_weather_site of feed version 1 in database test",
    );
    expect(list.groups).toEqual({
      temperature: ["01550"],
      precipitation: ["00003", "15207"],
      wind: ["00433"],
      gust: ["00433"],
    });
    const path = join(seed, SITE_LIST_PATH);
    await writeSiteList(path, list);
    expect(await readSiteList(seed)).toEqual({ list });
    expect(await readdir(join(seed, "dwd-reference"))).toEqual([
      "observation-sites-10_minutes.json",
    ]);
    expect(JSON.parse(await readFile(path, "utf8")).format).toBe("gerlines-observation-sites/1");
  });

  it("refuses an unknown group and a list larger than the request budget allows", () => {
    expect(() => siteList([{ parameter_group: "snow", site_id: 1 }], "t", "s")).toThrow(
      /unknown parameter group snow/,
    );
    const many = Array.from({ length: 2_501 }, (_, n) => ({
      parameter_group: "precipitation",
      site_id: n,
    }));
    expect(() => siteList(many, "t", "s")).toThrow(/2501 sites/);
    expect(() => siteList([], "t", "s")).toThrow(/names no site/);
  });
});
