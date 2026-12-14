import { isLocale, LOCALE_TAGS } from "@gerlines/i18n";
import type { MapWeather } from "@gerlines/schema/map-data";
import type { LayerSpecification, SourceSpecification } from "maplibre-gl";
import type { WeatherValue } from "../../layers/layer-state.ts";
import { layer, linearRamp, symbolLayer } from "../style/layer-kit.ts";
import type { MapStyleKind } from "../style/map-styles.ts";
import { mapPalette } from "../style/palette.ts";
import { roundedValue, siteValue, stepOf } from "./weather-scale.ts";

const SOURCE = "weather-sites";
const IMAGE_PREFIX = "weather-pill-";
const PILL_PX = 32;
const PILL_RADIUS_PX = 14;

/** Each site that measured the value, with its number and step colour; `c` is empty for a dry site. */
export function weatherFeatures(
  answer: MapWeather,
  value: WeatherValue,
  locale: string,
): GeoJSON.FeatureCollection {
  const format = new Intl.NumberFormat(isLocale(locale) ? LOCALE_TAGS[locale] : LOCALE_TAGS.en);
  return {
    type: "FeatureCollection",
    features: answer.sites.flatMap((site) => {
      const measured = siteValue(site, value);
      if (measured === null) return [];
      const shown = roundedValue(value, measured);
      const step = stepOf(value, shown);
      return [
        {
          type: "Feature" as const,
          properties: {
            label: step ? format.format(shown) : "",
            c: step?.fill.slice(1) ?? "",
            t: step?.text ?? "",
            rank: Math.abs(shown),
          },
          geometry: { type: "Point" as const, coordinates: [site[2], site[3]] },
        },
      ];
    }),
  };
}

export interface WeatherOverlay {
  readonly sources: Record<string, SourceSpecification>;
  readonly marks: LayerSpecification[];
  readonly labels: LayerSpecification[];
}

/**
 * A pill with the number at every site there is room for, the strongest first for gusts and rain; a dry site is a
 * small dot, so dry and not measured look different.
 */
export function weatherOverlay(
  features: GeoJSON.FeatureCollection,
  value: WeatherValue,
  style: MapStyleKind,
): WeatherOverlay {
  return {
    sources: { [SOURCE]: { type: "geojson", data: features } },
    marks: [
      layer({
        id: "weather-dry",
        type: "circle",
        source: SOURCE,
        filter: ["==", ["get", "c"], ""],
        paint: {
          "circle-radius": linearRamp(5, 1, 9, 2),
          "circle-color": mapPalette(style).labelWater,
          "circle-opacity": 0.7,
        },
      }),
    ],
    labels: [
      symbolLayer(
        "weather-values",
        { source: SOURCE },
        undefined,
        ["!=", ["get", "c"], ""],
        {
          "text-field": ["get", "label"],
          "text-font": ["Noto Sans Bold"],
          "text-size": linearRamp(5, 10.5, 9, 13),
          "icon-image": ["concat", IMAGE_PREFIX, ["get", "c"]],
          "icon-text-fit": "both",
          "icon-text-fit-padding": [1, 5, 1, 5],
          "icon-padding": linearRamp(5, 12, 8, 8),
          "text-padding": linearRamp(5, 12, 8, 8),
          "symbol-sort-key": value === "temperature" ? 0 : ["-", 0, ["get", "rank"]],
        },
        { "text-color": ["get", "t"] },
      ),
    ],
  };
}

export interface PillImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export interface ImageMap {
  hasImage(id: string): boolean;
  addImage(
    id: string,
    image: PillImage,
    options: {
      pixelRatio: number;
      stretchX: [number, number][];
      stretchY: [number, number][];
      content: [number, number, number, number];
    },
  ): unknown;
}

/** Draws the pill of a step colour when the style asks for it. */
export function addWeatherPill(map: ImageMap, id: string): void {
  if (!id.startsWith(IMAGE_PREFIX) || map.hasImage(id)) return;
  const canvas = document.createElement("canvas");
  canvas.width = PILL_PX;
  canvas.height = PILL_PX;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.fillStyle = `#${id.slice(IMAGE_PREFIX.length)}`;
  context.beginPath();
  context.roundRect(1, 1, PILL_PX - 2, PILL_PX - 2, PILL_RADIUS_PX);
  context.fill();
  const { data } = context.getImageData(0, 0, PILL_PX, PILL_PX);
  map.addImage(
    id,
    { width: PILL_PX, height: PILL_PX, data },
    {
      pixelRatio: 2,
      stretchX: [[PILL_RADIUS_PX + 1, PILL_PX - PILL_RADIUS_PX - 1]],
      stretchY: [[PILL_RADIUS_PX + 1, PILL_PX - PILL_RADIUS_PX - 1]],
      content: [4, 4, PILL_PX - 4, PILL_PX - 4],
    },
  );
}
