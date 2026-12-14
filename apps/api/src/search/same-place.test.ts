import { describe, expect, it } from "vitest";
import { metresApart, samePlace, samePlaceGroups, survivorFirst } from "./same-place.ts";

const duisburg = { name: "Duisburg Hbf", lon: 6.774528, lat: 51.430453 };
const duisburgTwin = { name: "Duisburg Hbf", lon: 6.777266, lat: 51.429918 };

describe("samePlace", () => {
  it("joins one folded name within 250 m", () => {
    expect(Math.round(metresApart(duisburg, duisburgTwin))).toBe(199);
    expect(samePlace(duisburg, duisburgTwin)).toBe(true);
    expect(
      samePlace(
        { name: "Decin-Priper", lon: 14.209291, lat: 50.785013 },
        { name: "Decin - Priper", lon: 14.209322, lat: 50.784998 },
      ),
    ).toBe(true);
  });

  it("keeps another name and a namesake farther away apart", () => {
    expect(samePlace(duisburg, { ...duisburgTwin, name: "Duisburg Hbf tief" })).toBe(false);
    expect(
      samePlace(
        { name: "Zittau", lon: 14.805745, lat: 50.904227 },
        { name: "Zittau", lon: 14.816982, lat: 50.898671 },
      ),
    ).toBe(false);
  });
});

describe("samePlaceGroups", () => {
  it("spans at most 250 m: a chain of places 222 m apart is not one group", () => {
    const step = 0.002;
    const items = [0, 1, 2, 3].map((k) => ({ id: k, name: "Halt", lon: 7, lat: 51 + k * step }));
    const groups = samePlaceGroups(items);
    expect(groups.map((group) => group.map(({ id }) => id))).toEqual([
      [0, 1],
      [2, 3],
    ]);
    for (const group of groups) {
      for (const a of group)
        for (const b of group) expect(metresApart(a, b)).toBeLessThanOrEqual(250);
    }
  });

  it("keeps the order of the first items", () => {
    const items = [
      { id: "b", name: "B", lon: 7, lat: 51 },
      { id: "a", name: "A", lon: 7, lat: 51 },
      { id: "b2", name: "B", lon: 7, lat: 51.0001 },
    ];
    expect(samePlaceGroups(items).map((group) => group.map(({ id }) => id))).toEqual([
      ["b", "b2"],
      ["a"],
    ]);
  });
});

describe("survivorFirst", () => {
  it("puts the tier station first, then the busiest, then the newest feed, then the smallest id", () => {
    const places = [
      { id: "d", tierStation: false, trains: 5 },
      { id: "c", tierStation: false, trains: 9, inNewestFeed: false },
      { id: "b", tierStation: false, trains: 9 },
      { id: "a", tierStation: false, trains: 9 },
      { id: "e", tierStation: true, trains: 1 },
    ];
    expect(places.sort(survivorFirst).map(({ id }) => id)).toEqual(["e", "a", "b", "c", "d"]);
  });
});
