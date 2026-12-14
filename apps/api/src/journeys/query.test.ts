import { JOURNEY_CATEGORIES } from "@gerlines/schema/journeys";
import { describe, expect, it } from "vitest";
import { CATEGORY_CODES } from "../router/categories.ts";
import { journeyCost, journeyQuerySchema, restoreTimeOffset } from "./query.ts";

const BASE = { from: "de:11000:900003201", to: "de:02000:10950" };

describe("journeyQuerySchema, WP-8.1 parameters", () => {
  it("uses the router's category codes in the shared contract", () => {
    expect([...JOURNEY_CATEGORIES]).toEqual([...CATEGORY_CODES]);
  });

  it("reads operator lists, trims them and drops duplicates", () => {
    const parsed = journeyQuerySchema.parse({
      ...BASE,
      operators: " DB Regio ,metronom,metronom",
      avoidOperators: "Flix",
    });
    expect(parsed.operators).toEqual(["DB Regio", "metronom"]);
    expect(parsed.avoidOperators).toEqual(["Flix"]);
  });

  it("accepts operator names with accents, digits, dots, ampersands and hyphens", () => {
    const parsed = journeyQuerySchema.parse({
      ...BASE,
      operators: "Österreichische Bundesbahnen,S-Bahn Hamburg,Go-Ahead,Bayerische Regiobahn 2,A&B.",
    });
    expect(parsed.operators).toHaveLength(5);
  });

  it("reads sort, results and maxChanges", () => {
    const parsed = journeyQuerySchema.parse({
      ...BASE,
      sort: "fewestChanges",
      results: "8",
      maxChanges: "0",
    });
    expect(parsed).toMatchObject({ sort: "fewestChanges", results: 8, maxChanges: 0 });
  });

  it("leaves sort and maxChanges unset by default and asks for five journeys", () => {
    const parsed = journeyQuerySchema.parse(BASE);
    expect(parsed.sort).toBeUndefined();
    expect(parsed.maxChanges).toBeUndefined();
    expect(parsed.results).toBe(5);
  });

  it.each([
    [{ operators: "D" }, "operators"],
    [{ operators: "DB,x" }, "operators"],
    [{ operators: "a,b,c,d,e,f".replace(/\w/g, "$&$&") }, "operators"],
    [{ operators: "x".repeat(41) }, "operators"],
    [{ operators: "DB;drop" }, "operators"],
    [{ operators: "(DB)" }, "operators"],
    [{ operators: ".DB" }, "operators"],
    [{ avoidOperators: "D" }, "avoidOperators"],
    [{ avoidOperators: "a|b" }, "avoidOperators"],
    [{ sort: "cheapest" }, "sort"],
    [{ sort: "FASTEST" }, "sort"],
    [{ results: "0" }, "results"],
    [{ results: "11" }, "results"],
    [{ results: "2.5" }, "results"],
    [{ results: "x" }, "results"],
    [{ maxChanges: "-1" }, "maxChanges"],
    [{ maxChanges: "9" }, "maxChanges"],
    [{ maxChanges: "one" }, "maxChanges"],
    [{ maxChanges: "" }, "maxChanges"],
    [{ results: "" }, "results"],
    [{ results: " 5" }, "results"],
  ])("rejects %j at %s", (input, path) => {
    const parsed = journeyQuerySchema.safeParse({ ...BASE, ...input });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path[0])).toContain(path);
  });
});

describe("journeyQuerySchema, journeys v2 parameters (WP-15.1)", () => {
  const ERFURT = "de:16051:8010101";
  const NUERNBERG = "de:09564:510";

  it("adds nothing to a query that does not use them", () => {
    const parsed = journeyQuerySchema.parse(BASE);
    for (const name of ["via", "viaStay", "preset", "transferBuffer", "stepFree", "bikes"]) {
      expect(parsed, name).not.toHaveProperty(name);
    }
  });

  it("reads up to two via stops with a stay in minutes each", () => {
    const parsed = journeyQuerySchema.parse({
      ...BASE,
      via: `${ERFURT},${NUERNBERG}`,
      viaStay: "30,0",
    });
    expect(parsed).toMatchObject({ via: [ERFURT, NUERNBERG], viaStay: [30, 0] });
  });

  it("takes a via stop without a stay, which the router reads as 0", () => {
    const parsed = journeyQuerySchema.parse({ ...BASE, via: ERFURT });
    expect(parsed.via).toEqual([ERFURT]);
    expect(parsed.viaStay).toBeUndefined();
  });

  it("accepts a stay of 720 minutes, the cap, alone or in sum", () => {
    expect(journeyQuerySchema.parse({ ...BASE, via: ERFURT, viaStay: "720" }).viaStay).toEqual([
      720,
    ]);
    expect(
      journeyQuerySchema.parse({ ...BASE, via: `${ERFURT},${NUERNBERG}`, viaStay: "700,20" })
        .viaStay,
    ).toEqual([700, 20]);
  });

  it("reads the preset, the transfer buffer, the step-free and bicycle switches and the reliable order", () => {
    const parsed = journeyQuerySchema.parse({
      ...BASE,
      preset: "regional",
      transferBuffer: "10",
      stepFree: "true",
      bikes: "false",
      sort: "mostReliable",
    });
    expect(parsed).toMatchObject({
      preset: "regional",
      transferBuffer: 10,
      stepFree: true,
      bikes: false,
      sort: "mostReliable",
    });
  });

  it.each([
    [{ via: "" }, "via"],
    [{ via: "de:1 1" }, "via"],
    [{ via: `${ERFURT},${NUERNBERG},de:14713:8010205` }, "via"],
    [{ via: `${ERFURT},${ERFURT}` }, "via"],
    [{ via: BASE.from }, "via"],
    [{ via: BASE.to }, "via"],
    [{ viaStay: "30" }, "viaStay"],
    [{ via: ERFURT, viaStay: "30,30" }, "viaStay"],
    [{ via: `${ERFURT},${NUERNBERG}`, viaStay: "30" }, "viaStay"],
    [{ via: ERFURT, viaStay: "-5" }, "viaStay"],
    [{ via: ERFURT, viaStay: "1.5" }, "viaStay"],
    [{ via: ERFURT, viaStay: "721" }, "viaStay"],
    [{ via: ERFURT, viaStay: "1000" }, "viaStay"],
    [{ via: `${ERFURT},${NUERNBERG}`, viaStay: "400,400" }, "viaStay"],
    [{ via: ERFURT, viaStay: "" }, "viaStay"],
    [{ preset: "local" }, "preset"],
    [{ preset: "regional", categories: "hsr,ld,night" }, "preset"],
    [{ transferBuffer: "15" }, "transferBuffer"],
    [{ transferBuffer: "5.0" }, "transferBuffer"],
    [{ stepFree: "yes" }, "stepFree"],
    [{ bikes: "1" }, "bikes"],
    [{ sort: "reliable" }, "sort"],
  ])("rejects %j at %s", (input, path) => {
    const parsed = journeyQuerySchema.safeParse({ ...BASE, ...input });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path[0])).toContain(path);
  });
});

describe("journeyCost", () => {
  const ERFURT = "de:16051:8010101";
  const NUERNBERG = "de:09564:510";
  const cost = (input: Record<string, string>) =>
    journeyCost(journeyQuerySchema.parse({ ...BASE, ...input }));

  it("is 1 for a query without via stops, 1 plus the via stops with them, and 1 more past 120 minutes of stay", () => {
    expect(cost({})).toBe(1);
    expect(cost({ sort: "mostReliable", preset: "fast" })).toBe(1);
    expect(cost({ via: ERFURT })).toBe(2);
    expect(cost({ via: ERFURT, viaStay: "120" })).toBe(2);
    expect(cost({ via: ERFURT, viaStay: "121" })).toBe(3);
    expect(cost({ via: `${ERFURT},${NUERNBERG}`, viaStay: "30,45" })).toBe(3);
    expect(cost({ via: `${ERFURT},${NUERNBERG}`, viaStay: "100,30" })).toBe(4);
  });
});

describe("restoreTimeOffset", () => {
  it("turns a plus decoded as a space back into the offset sign", () => {
    expect(restoreTimeOffset({ ...BASE, time: "2026-10-27T07:00:00 01:00" })).toEqual({
      ...BASE,
      time: "2026-10-27T07:00:00+01:00",
    });
  });

  it("leaves a Z time, a minus offset and a query without time alone", () => {
    expect(restoreTimeOffset({ ...BASE, time: "2026-10-27T06:00:00Z" }).time).toBe(
      "2026-10-27T06:00:00Z",
    );
    expect(restoreTimeOffset({ ...BASE, time: "2026-10-27T01:00:00-05:00" }).time).toBe(
      "2026-10-27T01:00:00-05:00",
    );
    expect(restoreTimeOffset(BASE)).toEqual(BASE);
  });
});

describe("results describes a minimum", () => {
  it("says at least in its description", () => {
    expect(journeyQuerySchema.shape.results.description).toMatch(/^At least /);
  });
});
