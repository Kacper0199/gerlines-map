import { describe, expect, it } from "vitest";
import { wordsOf } from "./fold.ts";
import {
  abroadByEva,
  FOREIGN_PLACES,
  type ForeignPlace,
  foreignPlaceId,
  foreignPlaceLinks,
  isUnitLabel,
  keptLabel,
  townOf,
} from "./foreign-places.ts";
import type { StationRecord } from "./records.ts";

function station(
  n: number,
  name: string,
  eva: number | null,
  dhid: string | null = null,
): StationRecord {
  return {
    id: `s${n}`,
    name,
    lon: 0,
    lat: 0,
    eva,
    dhid,
    lines: [],
    trainsToday: 10,
  };
}

const PRAGUE: ForeignPlace = {
  item: "Q1085",
  local: ["Praha"],
  names: { de: "Prag", en: "Prague", pl: "Praga" },
};
const VIENNA: ForeignPlace = {
  item: "Q1741",
  local: ["Wien"],
  names: { en: "Vienna", pl: "Wiedeń" },
};
const USTI: ForeignPlace = {
  item: "Q156974",
  local: ["Ústí nad Labem"],
  names: { pl: "Uście nad Łabą" },
};
const STREKOV: ForeignPlace = {
  item: "Q9347648",
  local: ["Ústí nad Labem-Střekov"],
  names: { pl: "Střekov" },
};

describe("towns abroad", () => {
  it("reads an EVA number outside Germany by its UIC country code", () => {
    expect(abroadByEva(5400003)).toBe(true);
    expect(abroadByEva(8000207)).toBe(false);
    expect(abroadByEva(null)).toBe(false);
  });

  it("links the stations abroad whose name begins with a town's own name as whole words", () => {
    const stations = [
      station(1, "Praha hlavni nadrazi", null),
      station(2, "Praha-Holesovice", 5400014),
      station(3, "Wien Hbf", 8103000),
      station(4, "Wiener Neustadt Hbf", 8100516),
      station(5, "Kassel Wiener Straße", null),
      station(6, "Wien Mitte", 8000000),
      station(7, "Wien Nord", null, "de:01001:1"),
      station(8, "Praha Masarykovo", null),
    ];
    const placed = [{ stationId: "s5", placeIds: ["town:06611000"], tier: 3 }];
    const placedAbroad = [{ stationId: "s8", placeIds: ["town:1"], tier: null }];
    const links = foreignPlaceLinks([PRAGUE, VIENNA], stations, [...placed, ...placedAbroad]);
    expect(links.stationPlaces.map((link) => [link.stationId, link.placeIds[0]])).toEqual([
      ["s1", foreignPlaceId("Q1085")],
      ["s2", foreignPlaceId("Q1085")],
      ["s3", foreignPlaceId("Q1741")],
    ]);
    expect(links.stationPlaces.every((link) => link.tier === null)).toBe(true);
  });

  it("gives a station to the town with the longest own name it begins with", () => {
    const stations = [
      station(1, "Ústí nad Labem hl.n.", 5400002),
      station(2, "Ústí nad Labem-Střekov", 5400004),
    ];
    const links = foreignPlaceLinks([USTI, STREKOV], stations, []);
    expect(links.stationPlaces.map((link) => link.placeIds[0])).toEqual([
      foreignPlaceId("Q156974"),
      foreignPlaceId("Q9347648"),
    ]);
  });

  it("adds the labels of a town with a station as names, and none of a town without one", () => {
    const links = foreignPlaceLinks([PRAGUE, VIENNA], [station(1, "Wien Hbf", 8103000)], []);
    expect(links.aliases).toEqual([
      { name: "Vienna", language: "en", placeId: "abroad:Q1741", asName: true },
      { name: "Wiedeń", language: "pl", placeId: "abroad:Q1741", asName: true },
    ]);
  });

  it("keeps a label that is a name of its own, not an administrative unit or a longer form", () => {
    expect(keptLabel("Prag", ["Praha"])).toBe("Prag");
    expect(keptLabel("Straßburg", ["Strasbourg"])).toBe("Straßburg");
    expect(keptLabel("Döttingen (Szwajcaria)", ["Döttingen"])).toBeNull();
    expect(keptLabel("Myslowice, Silesian Voivodeship", ["Myslowice"])).toBeNull();
    expect(keptLabel("Hradec Králové / Königgrätz", ["Hradec Králové"])).toBeNull();
    expect(keptLabel("Bolesławiec [Bunzlau]", ["Bolesławiec"])).toBeNull();
    expect(keptLabel("Gmina Sztokholm", ["Stockholm"])).toBeNull();
    expect(keptLabel("Kanton Zürich", ["Zürich"])).toBeNull();
    expect(keptLabel("Klagenfurt am Wörthersee", ["Klagenfurt"])).toBeNull();
    expect(keptLabel("Brig-Glis", ["Brig"])).toBeNull();
    expect(keptLabel("Badgastein", ["Bad Gastein"])).toBeNull();
  });

  it("finds a station's town at the nearest level of its areas whose label its name begins with", () => {
    const labels: Record<string, string[]> = {
      Q2: ["Praha 2", "Prague 2"],
      Q1085: ["Praha", "Prague", "Prag"],
      Q213: ["Česko", "Czechia"],
    };
    const labelsOf = (item: string) => labels[item] ?? [];
    expect(townOf(["Praha hlavni nadrazi"], [["Q2"], ["Q1085"], ["Q213"]], labelsOf)).toEqual({
      item: "Q1085",
      local: ["Praha"],
    });
    expect(townOf(["Brno hl.n."], [["Q2"], ["Q1085"]], labelsOf)).toBeNull();
  });

  it("passes over an administrative unit whose label a station name begins with", () => {
    const labels: Record<string, string[]> = {
      Q72: ["Zürich", "Zurich"],
      Q11943: ["Kanton Zürich", "Canton of Zurich", "Zürich"],
    };
    const labelsOf = (item: string) => labels[item] ?? [];
    const unitOf = (item: string) => (labels[item] ?? []).slice(0, 2).some(isUnitLabel);
    expect(townOf(["Zürich Flughafen"], [["Q5"], ["Q11943"]], labelsOf, unitOf)).toBeNull();
    expect(townOf(["Zürich HB"], [["Q72"], ["Q11943"]], labelsOf, unitOf)?.item).toBe("Q72");
    expect(isUnitLabel("Myslowice, Silesian Voivodeship")).toBe(false);
    expect(isUnitLabel("Stockholms län")).toBe(true);
  });

  it("commits towns whose names differ from their own and lead somewhere", () => {
    expect(FOREIGN_PLACES.length).toBeGreaterThanOrEqual(60);
    for (const place of FOREIGN_PLACES) {
      expect(place.item).toMatch(/^Q\d+$/);
      expect(place.local.length).toBeGreaterThan(0);
      const own = new Set(place.local.map((name) => wordsOf(name).join("")));
      for (const name of Object.values(place.names)) {
        expect(own.has(wordsOf(name).join("")), `${place.item} ${name}`).toBe(false);
      }
    }
    const owners = new Map<string, string>();
    for (const place of FOREIGN_PLACES) {
      for (const name of place.local) {
        const own = wordsOf(name).join(" ");
        expect(owners.get(own) ?? place.item, `${own} of two towns`).toBe(place.item);
        owners.set(own, place.item);
      }
    }
    const prague = FOREIGN_PLACES.find((place) => place.item === "Q1085");
    expect(prague?.names).toEqual({ de: "Prag", en: "Prague", pl: "Praga" });
  });
});
