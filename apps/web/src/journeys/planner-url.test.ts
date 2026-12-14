import { describe, expect, it } from "vitest";
import { parseUrlView, writeUrlView } from "../url/url-state.ts";
import {
  CLOSED_PLANNER,
  type PlannerUrl,
  parsePlannerUrl,
  readablePlannerSearch,
  sameSearch,
  writePlannerUrl,
} from "./planner-url.ts";

const BERLIN = "8c1b6a9e-0d6f-5c1d-9a51-6f3f1f3a2b10";
const MUENCHEN = "1d1b6a9e-0d6f-5c1d-9a51-6f3f1f3a2b11";
const ERFURT = "2e1b6a9e-0d6f-5c1d-9a51-6f3f1f3a2b12";

const FULL: PlannerUrl = {
  open: true,
  from: BERLIN,
  to: MUENCHEN,
  time: "2026-11-10T07:00",
  arriveBy: true,
  categories: ["rfast", "reg"],
  operator: "metronom",
  via: ERFURT,
  viaStay: 60,
  preset: "regional",
  transferBuffer: 5,
  order: "reliable",
  selected: "0123456789abcdef",
};

describe("planner address", () => {
  it("round trips every field", () => {
    const search = writePlannerUrl("", FULL);
    expect(search).toBe(
      `?plan=1&jfrom=${BERLIN}&jto=${MUENCHEN}&jtime=2026-11-10T07:00&jarr=1&jcat=rfast,reg&jop=metronom&jvia=${ERFURT}&jstay=60&jpre=regional&jbuf=5&jsort=reliable&jsel=0123456789abcdef`,
    );
    expect(parsePlannerUrl(search)).toEqual(FULL);
  });

  it("is closed without plan=1 whatever else the address holds", () => {
    expect(parsePlannerUrl(`?jfrom=${BERLIN}`)).toEqual({ ...CLOSED_PLANNER, from: BERLIN });
    expect(parsePlannerUrl("?lang=de")).toEqual(CLOSED_PLANNER);
    expect(writePlannerUrl(`?plan=1&jfrom=${BERLIN}&lang=de`, CLOSED_PLANNER)).toBe("?lang=de");
  });

  it("keeps a planner set aside by another panel without plan=1", () => {
    const aside = { ...FULL, open: false };
    const search = writePlannerUrl("?lang=de", aside);
    expect(search).toBe(
      `?lang=de&jfrom=${BERLIN}&jto=${MUENCHEN}&jtime=2026-11-10T07:00&jarr=1&jcat=rfast,reg&jop=metronom&jvia=${ERFURT}&jstay=60&jpre=regional&jbuf=5&jsort=reliable&jsel=0123456789abcdef`,
    );
    expect(parsePlannerUrl(search)).toEqual(aside);
    expect(sameSearch(aside, FULL)).toBe(false);
  });

  it("drops what it cannot read and keeps the rest", () => {
    const parsed = parsePlannerUrl(
      `?plan=1&jfrom=nope&jto=${MUENCHEN.toUpperCase()}&jtime=2026-02-30T07:00&jcat=ice,reg&jop=%22x%22&jsel=XYZ`,
    );
    expect(parsed).toEqual({ ...CLOSED_PLANNER, open: true, to: MUENCHEN });
  });

  it("reads an operator list as the form and the server take it, and refuses what the server would", () => {
    const read = (value: string) =>
      parsePlannerUrl(`?plan=1&jop=${encodeURIComponent(value)}`).operator;
    expect(read("erixx, metronom")).toBe("erixx, metronom");
    expect(read("DB Regio AG")).toBe("DB Regio AG");
    expect(read("Länderbahn,ODEG")).toBe("Länderbahn,ODEG");
    expect(read("a,b,c,d,e,f")).toBeNull();
    expect(read("x")).toBeNull();
    expect(read("erixx,")).toBeNull();
    expect(read(`${"a".repeat(41)}`)).toBeNull();
    const back = writePlannerUrl("", { ...FULL, operator: "erixx, metronom" });
    expect(parsePlannerUrl(back).operator).toBe("erixx, metronom");
  });

  it("reads every category, or none, as all of them", () => {
    expect(parsePlannerUrl("?plan=1&jcat=hsr,ld,night,rfast,reg,sbahn").categories).toBeNull();
    expect(parsePlannerUrl("?plan=1&jcat=").categories).toBeNull();
    expect(parsePlannerUrl("?plan=1&jcat=reg,hsr").categories).toEqual(["hsr", "reg"]);
  });

  it("lives beside the map view parameters without touching them", () => {
    const view = `?train=${BERLIN}&land=DE-BY&map=8.00,50.00000,10.00000&lang=pl`;
    const both = writePlannerUrl(view, FULL);
    expect(parseUrlView(both)).toEqual(parseUrlView(view));
    expect(parsePlannerUrl(writeUrlView(both, parseUrlView(view)))).toEqual(FULL);
  });

  it("reads options the form cannot hold as none", () => {
    const parsed = parsePlannerUrl("?plan=1&jstay=60&jpre=slow&jbuf=7&jsort=cheap");
    expect(parsed).toEqual({ ...CLOSED_PLANNER, open: true });
    expect(parsePlannerUrl(`?plan=1&jvia=${ERFURT}&jstay=721`)).toMatchObject({
      via: ERFURT,
      viaStay: 0,
    });
  });

  it("compares searches without the shown journey and the order of the list", () => {
    expect(sameSearch(FULL, { ...FULL, selected: null })).toBe(true);
    expect(sameSearch(FULL, { ...FULL, order: "departure" })).toBe(true);
    expect(sameSearch(FULL, { ...FULL, viaStay: 45 })).toBe(false);
    expect(sameSearch(FULL, { ...FULL, preset: "fast" })).toBe(false);
    expect(sameSearch(FULL, { ...FULL, transferBuffer: 10 })).toBe(false);
    expect(sameSearch(FULL, { ...FULL, time: "2026-11-10T08:00" })).toBe(false);
    expect(sameSearch(FULL, { ...FULL, categories: ["reg", "rfast"] })).toBe(false);
  });
});

describe("readable planner address", () => {
  const ID = "11111111-1111-4111-8111-111111111111";

  it("drops each planner part it cannot read and keeps everything else in place", () => {
    expect(
      readablePlannerSearch(
        `?lang=pl&plan=1&jfrom=bad&jto=${ID}&jtime=soon&jcat=hsr,boat&jpre=all&map=7.00,51.0,10.0`,
      ),
    ).toBe(`?lang=pl&plan=1&jto=${ID}&jpre=all&map=7.00,51.0,10.0`);
  });

  it("leaves a readable address as it was written", () => {
    const search = `?plan=1&jfrom=${ID.toUpperCase()}&jcat=hsr,ld&jop=DB%20Regio&jvia=${ID}&jstay=30`;
    expect(readablePlannerSearch(search)).toBe(search);
  });

  it("drops the shown journey with an end that names no station", () => {
    const shown = "jsel=0123456789abcdef";
    expect(readablePlannerSearch(`?plan=1&jfrom=${ID}&jto=${ID}&${shown}`, ["jfrom", "jto"])).toBe(
      "?plan=1",
    );
    expect(readablePlannerSearch(`?plan=1&jfrom=x&jto=y&${shown}`)).toBe("?plan=1");
    expect(readablePlannerSearch(`?plan=1&jfrom=${ID}&jto=${ID}&${shown}`)).toBe(
      `?plan=1&jfrom=${ID}&jto=${ID}&${shown}`,
    );
  });

  it("drops the stay with a via that names no station", () => {
    expect(readablePlannerSearch(`?plan=1&jvia=${ID}&jstay=30`, ["jvia"])).toBe("?plan=1");
    expect(readablePlannerSearch("?plan=1&jstay=30")).toBe("?plan=1");
  });

  it("keeps a part whose name it cannot decode instead of failing", () => {
    expect(readablePlannerSearch("?%zz=1&plan=1&jfrom=bad")).toBe("?%zz=1&plan=1");
    expect(readablePlannerSearch("?plan=1&jtime=%E0%A4%A")).toBe("?plan=1");
  });
});
