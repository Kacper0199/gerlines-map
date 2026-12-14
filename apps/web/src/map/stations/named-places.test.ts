import { featureFilter, validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { describe, expect, it } from "vitest";
import { buildStyle } from "../style/build-style.ts";
import { placeLayers } from "../style/layers-vector.ts";
import { mapPalette } from "../style/palette.ts";
import {
  matchNamedPlaces,
  namedPlacesFilter,
  placeNamesOf,
  type StationPoint,
} from "./named-places.ts";

const MITTENWALD: StationPoint = {
  name: "Mittenwald",
  lon: 11.26552,
  lat: 47.44014,
  tier: 1,
  z: 7,
};
const ST_GOAR: StationPoint = { name: "St. Goar", lon: 7.71459, lat: 50.15016, tier: 3, z: 9 };
const PLACES = [
  { name: "Mittenwald", lon: 11.2628, lat: 47.4427 },
  { name: "Mittenwald", lon: 13.5, lat: 52.3 },
  { name: "Sankt Goar", lon: 7.7172, lat: 50.1502 },
  { name: "Sankt Goarshausen", lon: 7.7303, lat: 50.1569 },
  { name: "Biebernheim", lon: 7.7, lat: 50.14 },
];
const TILE_EXTENT = 8192;

function tileOf(lon: number, lat: number, z: number) {
  const n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const rad = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  const canonical = { z, x: Math.floor(x), y: Math.floor(y) };
  const point = {
    x: Math.round((x - canonical.x) * TILE_EXTENT),
    y: Math.round((y - canonical.y) * TILE_EXTENT),
  };
  return { canonical, point };
}

/** Whether a place point of this name at this spot passes `filter` in a tile of zoom `z`. */
function shows(filter: unknown, name: string, lon: number, lat: number, z: number): boolean {
  const { canonical, point } = tileOf(lon, lat, z);
  const feature = {
    type: 1,
    id: 1,
    properties: { name, class: "village" },
    geometry: [[point]],
    loadGeometry: () => [[point]],
  };
  return featureFilter(filter as never, "layers[0].filter").filter(
    { zoom: z },
    feature as never,
    { ...canonical, key: 0 } as never,
  );
}

const placeFilter = (named: unknown) => {
  const village = placeLayers(mapPalette("dark"), "en", [], named as never).find(
    (entry) => entry.id === "place_village",
  );
  return (village as { filter: unknown }).filter;
};

describe("placeNamesOf", () => {
  it("names a place the way the station is named, with Sankt and St. as one", () => {
    expect(placeNamesOf("Mittenwald")).toEqual(["Mittenwald"]);
    expect(placeNamesOf("St. Goar")).toEqual(["St. Goar", "Sankt Goar"]);
    expect(placeNamesOf("Sankt Ingbert")).toEqual(["Sankt Ingbert", "St. Ingbert"]);
    expect(placeNamesOf("Bad St. Peter")).toEqual(["Bad St. Peter"]);
  });
});

describe("matchNamedPlaces", () => {
  it("finds the places a station of the same name stands near, from the first whole zoom its name shows at", () => {
    expect(matchNamedPlaces(PLACES, [MITTENWALD, ST_GOAR])).toEqual([
      { name: "Mittenwald", lon: 11.26552, lat: 47.44014, zoom: 9, station: "Mittenwald" },
      { name: "Sankt Goar", lon: 7.71459, lat: 50.15016, zoom: 11, station: "St. Goar" },
    ]);
  });

  it("finds nothing without stations or places", () => {
    expect(matchNamedPlaces(PLACES, [])).toEqual([]);
    expect(matchNamedPlaces([], [MITTENWALD])).toEqual([]);
  });
});

describe("namedPlacesFilter", () => {
  it("is nothing for no places", () => {
    expect(namedPlacesFilter([])).toBeNull();
  });

  const named = namedPlacesFilter(matchNamedPlaces(PLACES, [MITTENWALD, ST_GOAR]));
  const filter = placeFilter(named);

  it("leaves out the place a station of the same name stands in, once the station is named", () => {
    expect(shows(filter, "Mittenwald", 11.2628, 47.4427, 10)).toBe(false);
    expect(shows(filter, "Sankt Goar", 7.7172, 50.1502, 13)).toBe(false);
  });

  it("keeps the place while the station has no name on the map yet", () => {
    expect(shows(filter, "Mittenwald", 11.2628, 47.4427, 8)).toBe(true);
    expect(shows(filter, "Sankt Goar", 7.7172, 50.1502, 10)).toBe(true);
  });

  it("keeps a place of the same name far from the station, and every other name", () => {
    expect(shows(filter, "Mittenwald", 13.5, 52.3, 12)).toBe(true);
    expect(shows(filter, "Sankt Goarshausen", 7.7303, 50.1569, 13)).toBe(true);
    expect(shows(filter, "Biebernheim", 7.7, 50.14, 13)).toBe(true);
  });

  it("gives a valid style", () => {
    const spec = buildStyle({
      style: "light",
      assetBaseUrl: "https://gerlines.test",
      labelLanguage: "de",
      namedPlaces: named,
    });
    expect(validateStyleMin(spec)).toEqual([]);
    const town = spec.layers.find((entry) => entry.id === "place_town") as { filter: unknown };
    expect(JSON.stringify(town.filter)).toContain("Sankt Goar");
  });
});
