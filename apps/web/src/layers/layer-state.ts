import { type PreferenceStorage, readPreference, writePreference } from "../modes/preference.ts";

/** Every switchable layer of the map. */
export const LAYER_IDS = ["rail", "stations", "warnings", "weather", "works"] as const;
export type LayerId = (typeof LAYER_IDS)[number];

export const AVAILABLE_LAYERS = LAYER_IDS;
export type AvailableLayer = (typeof AVAILABLE_LAYERS)[number];

export const WEATHER_VALUES = ["temperature", "gust", "precipitation"] as const;
export type WeatherValue = (typeof WEATHER_VALUES)[number];

export type LayerSwitches = Readonly<Record<LayerId, boolean>>;

export const DEFAULT_LAYERS: LayerSwitches = {
  rail: true,
  stations: true,
  warnings: false,
  weather: false,
  works: false,
};

export const LAYERS_PARAM = "layers";
export const LAYERS_KEY = "gerlines.layers";
export const WEATHER_VALUE_KEY = "gerlines.weatherValue";
const SEPARATOR = ".";
const NONE = "none";

/** `rail.stations`, or `none`; null when the text names no layer that can be shown. */
export function parseLayers(text: string | null | undefined): LayerSwitches | null {
  if (!text) return null;
  const names = text.trim().toLowerCase().split(SEPARATOR);
  const known = AVAILABLE_LAYERS.filter((id) => names.includes(id));
  if (known.length === 0 && names.join() !== NONE) return null;
  return Object.fromEntries(
    LAYER_IDS.map((id) => [id, (known as readonly string[]).includes(id)]),
  ) as Record<LayerId, boolean>;
}

export function formatLayers(layers: LayerSwitches): string {
  return AVAILABLE_LAYERS.filter((id) => layers[id]).join(SEPARATOR) || NONE;
}

/** The layers a visit starts with: the link's, else the stored ones, else the defaults. */
export function startLayers(search: string, storage?: PreferenceStorage): LayerSwitches {
  const stored = readPreference(
    LAYERS_KEY,
    (value): value is string => typeof value === "string",
    "",
    storage,
  );
  return (
    parseLayers(new URLSearchParams(search).get(LAYERS_PARAM)) ??
    parseLayers(stored) ??
    DEFAULT_LAYERS
  );
}

export function storeLayers(layers: LayerSwitches, storage?: PreferenceStorage): void {
  writePreference(LAYERS_KEY, formatLayers(layers), storage);
}

/** The address search with the layers written in; the defaults leave it without the parameter. */
export function writeLayersParam(search: string, layers: LayerSwitches): string {
  const params = new URLSearchParams(search);
  params.delete(LAYERS_PARAM);
  const rest = params.toString().replaceAll("%2C", ",");
  const value = formatLayers(layers);
  const own = value === formatLayers(DEFAULT_LAYERS) ? "" : `${LAYERS_PARAM}=${value}`;
  const query = [rest, own].filter((part) => part !== "").join("&");
  return query === "" ? "" : `?${query}`;
}

export function isWeatherValue(value: unknown): value is WeatherValue {
  return WEATHER_VALUES.includes(value as WeatherValue);
}
