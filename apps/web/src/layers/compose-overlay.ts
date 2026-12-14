import type { LayerSpecification, SourceSpecification } from "maplibre-gl";
import {
  RAIL_NETWORK_SOURCE,
  railNetworkLayers,
  railNetworkSource,
} from "../map/signals/rail-network-layer.ts";
import { type WarningFeatures, warningOverlay } from "../map/signals/warning-layers.ts";
import { weatherOverlay } from "../map/signals/weather-layers.ts";
import { worksOverlay } from "../map/signals/works-layers.ts";
import { reachOverlay } from "../map/stations/reach-layer.ts";
import {
  type StationCollections,
  type StationOverlay,
  stationOverlay,
} from "../map/stations/station-layers.ts";
import type { MapStyleKind } from "../map/style/map-styles.ts";
import type { MapOverlay, OverlayOf } from "../map/style/overlay.ts";
import type { LayerSwitches, WeatherValue } from "./layer-state.ts";

/** Beside the rail network motorways read as more rail lines until the view is a region. */
const MOTORWAYS_BESIDE_RAILS_ZOOM = 8.5;

export interface OverlayInput {
  readonly origin: string;
  readonly on: LayerSwitches;
  readonly stations?: StationCollections;
  readonly selectedStation?: string | null;
  readonly warnings?: WarningFeatures | null;
  readonly weather?: GeoJSON.FeatureCollection | null;
  readonly weatherValue?: WeatherValue;
  readonly works?: GeoJSON.FeatureCollection | null;
  /** The stations reached from the selected one; they take the place of the station marks. */
  readonly reach?: {
    readonly features: GeoJSON.FeatureCollection;
    readonly minutes: number;
  } | null;
}

function shownWorks(on: boolean, works: OverlayInput["works"], style: MapStyleKind) {
  return worksOverlay(on && works ? works : null, style);
}

function shownStations(
  stations: StationCollections,
  selected: string | null,
  reach: OverlayInput["reach"],
  style: MapStyleKind,
): StationOverlay {
  const layers = stationOverlay(stations, style, selected);
  if (!reach) return layers;
  const reached = reachOverlay(reach.features, reach.minutes, style);
  return {
    ...layers,
    sources: { ...layers.sources, ...reached.sources },
    marks: reached.marks,
  };
}

/** The style layers of everything switched on, for the map style the map shows. */
export function composeOverlay({
  origin,
  on,
  stations = {},
  selectedStation = null,
  warnings = null,
  weather = null,
  weatherValue = "temperature",
  works,
  reach = null,
}: OverlayInput): OverlayOf {
  return ({ style }): MapOverlay => {
    const sources: Record<string, SourceSpecification> = {};
    const areas: LayerSpecification[] = [];
    const underTrains: LayerSpecification[] = [];
    const labels: LayerSpecification[] = [];
    const topLabels: LayerSpecification[] = [];
    if (on.warnings && warnings) {
      const layers = warningOverlay(warnings, style);
      Object.assign(sources, layers.sources);
      areas.push(...layers.areas);
      labels.push(...layers.labels);
    }
    if (on.rail) {
      sources[RAIL_NETWORK_SOURCE] = railNetworkSource(origin);
      underTrains.push(...railNetworkLayers(style));
    }
    const drawnWorks = shownWorks(on.works, works, style);
    Object.assign(sources, drawnWorks.sources);
    underTrains.push(...drawnWorks.marks);
    const places = shownStations(on.stations ? stations : {}, selectedStation, reach, style);
    Object.assign(sources, places.sources);
    underTrains.push(...places.marks);
    labels.push(...places.labels);
    topLabels.push(...places.topLabels);
    if (on.weather && weather) {
      const layers = weatherOverlay(weather, weatherValue, style);
      Object.assign(sources, layers.sources);
      underTrains.push(...layers.marks);
      labels.push(...layers.labels);
    }
    return {
      sources,
      areas,
      underTrains,
      labels,
      topLabels,
      baseRails: on.rail ? "close" : "none",
      ...(on.rail ? { motorwaysFrom: MOTORWAYS_BESIDE_RAILS_ZOOM } : {}),
    };
  };
}
