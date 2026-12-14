import { create, type StoreApi, type UseBoundStore } from "zustand";
import { type PreferenceStorage, readPreference, writePreference } from "../modes/preference.ts";
import {
  AVAILABLE_LAYERS,
  isWeatherValue,
  type LayerId,
  type LayerSwitches,
  startLayers,
  storeLayers,
  WEATHER_VALUE_KEY,
  type WeatherValue,
  writeLayersParam,
} from "./layer-state.ts";

/** What a layer's data is doing: `missing` says the server holds none for the shown time. */
export type LayerPhase = "idle" | "loading" | "ready" | "missing" | "error";

export interface LayerData {
  readonly phase: LayerPhase;
  /** How many marks or areas the layer holds. */
  readonly count: number;
  /** When the shown data were observed or last recorded, ISO 8601. */
  readonly at: string | null;
}

export type DataLayer = "stations" | "warnings" | "weather" | "works";

export const NO_DATA: LayerData = { phase: "idle", count: 0, at: null };

export interface LayerState {
  readonly on: LayerSwitches;
  readonly weatherValue: WeatherValue;
  readonly data: Readonly<Record<DataLayer, LayerData>>;
  setLayer(id: LayerId, on: boolean): void;
  setWeatherValue(value: WeatherValue): void;
  setData(id: DataLayer, data: LayerData): void;
}

export interface LayerStoreOptions {
  readonly search: () => string;
  readonly writeSearch: (search: string) => void;
  readonly storage?: PreferenceStorage;
}

export function createLayerStore({
  search,
  writeSearch,
  storage,
}: LayerStoreOptions): UseBoundStore<StoreApi<LayerState>> {
  return create<LayerState>()((set, get) => ({
    on: startLayers(search(), storage),
    weatherValue: readPreference(WEATHER_VALUE_KEY, isWeatherValue, "temperature", storage),
    data: { stations: NO_DATA, warnings: NO_DATA, weather: NO_DATA, works: NO_DATA },
    setLayer: (id, on) => {
      const held = get().on;
      if (held[id] === on || !(AVAILABLE_LAYERS as readonly string[]).includes(id)) return;
      const next = { ...held, [id]: on };
      set({ on: next });
      storeLayers(next, storage);
      writeSearch(writeLayersParam(search(), next));
    },
    setWeatherValue: (weatherValue) => {
      if (get().weatherValue === weatherValue) return;
      set({ weatherValue });
      writePreference(WEATHER_VALUE_KEY, weatherValue, storage);
    },
    setData: (id, data) => set({ data: { ...get().data, [id]: data } }),
  }));
}

/** The switchable layers of the map, kept for the next visit and in the address. */
export const useLayers = createLayerStore({
  search: () => globalThis.location?.search ?? "",
  writeSearch: (search) => {
    const { history, location } = globalThis;
    if (search !== location.search) {
      history.replaceState(history.state, "", `${location.pathname}${search}${location.hash}`);
    }
  },
});
