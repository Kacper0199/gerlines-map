import type { MapWarning, MapWeather } from "@gerlines/schema/map-data";
import { describe, expect, it } from "vitest";
import { namePoint, warningText } from "./warning-layers.ts";
import { weatherFeatures } from "./weather-layers.ts";
import { roundedValue, siteValue, stepOf, WEATHER_SCALE } from "./weather-scale.ts";

const weather: MapWeather = {
  at: "2026-11-13T12:00:00.000Z",
  hour: "2026-11-13T12:00:00.000Z",
  sites: [
    [1, "Wet", 7, 50, 92, -0.3, 20, 2.4],
    [2, "Dry", 8, 51, 40, 9.6, null, 0],
    [3, "No rain gauge", 9, 52, 40, 12, 5, null],
  ],
  sources: [],
};

const properties = (value: Parameters<typeof weatherFeatures>[1], locale = "de") =>
  weatherFeatures(weather, value, locale).features.map((feature) => feature.properties);

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * (r as number) + 0.7152 * (g as number) + 0.0722 * (b as number);
}

describe("weather layer", () => {
  it("keeps dry apart from not measured", () => {
    expect(properties("precipitation")).toEqual([
      expect.objectContaining({ label: "2,4", c: "2F6FB8" }),
      expect.objectContaining({ label: "", c: "" }),
    ]);
  });

  it("writes the decimal mark of every interface language", () => {
    const first = (locale: string) => properties("precipitation", locale)[0]?.label;
    expect(["en", "nl", "fr", "cs", "da", "es", "it", "xx"].map(first)).toEqual([
      "2.4",
      "2,4",
      "2,4",
      "2,4",
      "2,4",
      "2,4",
      "2,4",
      "2.4",
    ]);
  });

  it("shows gusts in km per hour on the steps of the warning thresholds", () => {
    expect(properties("gust").map((entry) => entry?.label)).toEqual(["72", "18"]);
    expect(stepOf("gust", 72)?.from).toBe(65);
    expect(siteValue(weather.sites[1] as MapWeather["sites"][number], "gust")).toBeNull();
  });

  it("writes no minus zero", () => {
    expect(Object.is(roundedValue("temperature", -0.3), 0)).toBe(true);
    expect(properties("temperature")[0]?.label).toBe("0");
  });

  it("keeps every number readable on its pill", () => {
    for (const { fill, text } of Object.values(WEATHER_SCALE).flat()) {
      const [low, high] = [luminance(fill), luminance(text)].sort((a, b) => a - b) as [
        number,
        number,
      ];
      expect((high + 0.05) / (low + 0.05), `${text} on ${fill}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("warning layer", () => {
  const area = (...squares: [number, number, number][]): MapWarning["area"] => ({
    type: "MultiPolygon",
    coordinates: squares.map(([x, y, size]) => [
      [
        [x, y],
        [x + size, y],
        [x + size, y + size],
        [x, y + size],
        [x, y],
      ],
    ]),
  });

  it("puts the name in the middle of the largest area", () => {
    const [lon, lat] = namePoint({ area: area([0, 0, 1], [10, 40, 2]) }) as [number, number];
    expect(lon).toBeCloseTo(11, 6);
    expect(lat).toBeCloseTo(41, 6);
    expect(namePoint({ area: null })).toBeNull();
  });

  it("takes the issuer's own text: the interface language, else English, else what is held", () => {
    const texts = ["de-DE", "en-GB"].map((language) => ({ language })) as MapWarning["texts"];
    expect(warningText({ texts }, "de")?.language).toBe("de-DE");
    expect(warningText({ texts }, "pl")?.language).toBe("en-GB");
    expect(warningText({ texts: texts.slice(0, 1) }, "pl")?.language).toBe("de-DE");
    expect(warningText({ texts: [] }, "pl")).toBeUndefined();
    expect(warningText({ texts }, "fr")?.language).toBe("en-GB");
  });
});
