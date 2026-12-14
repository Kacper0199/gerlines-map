import { useJourneysCopy } from "@gerlines/i18n/journeys";
import { useLocale } from "@gerlines/i18n/react";
import type {
  MapStations,
  MapWarnings,
  MapWeather,
  MapWorks,
  StationTier,
} from "@gerlines/schema/map-data";
import { useEffect, useMemo, useState } from "react";
import { formatChanges, formatDuration } from "../journeys/format.ts";
import { warningFeatures } from "../map/signals/warning-layers.ts";
import { addWeatherPill, weatherFeatures } from "../map/signals/weather-layers.ts";
import { worksFeatures } from "../map/signals/works-layers.ts";
import { REACH_MARK_LAYER, reachFeatures, reachFilter } from "../map/stations/reach-layer.ts";
import {
  STATION_LOAD_ZOOM,
  type StationCollections,
  stationCollection,
} from "../map/stations/station-layers.ts";
import type { TrainMap } from "../map/train-map.ts";
import { openReachJourney } from "../reach/open-journey.ts";
import { useReachStore } from "../reach/store.ts";
import { usePlaceStore } from "../state/place-store.ts";
import { useAppStore } from "../state/store.ts";
import { loadStation } from "../url/apply-view.ts";
import { browserApplyStores } from "../url/store-target.ts";
import { composeOverlay } from "./compose-overlay.ts";
import { groundTargets, type HoveredStation } from "./ground-targets.ts";
import { type GroundPick, warningPickOf, worksPickOf } from "./picks.ts";
import { useShownDay, useShownTime } from "./shown-time.ts";
import { type DataLayer, type LayerData, NO_DATA, useLayers } from "./store.ts";
import { type TimedAnswer, useTimedAnswer } from "./use-timed-answer.ts";
import { type GroundAnchor, WarningCard } from "./WarningCard.tsx";
import { WorksCard } from "./WorksCard.tsx";

const API = "/api/v1/map";
const WARNINGS_STEP_MS = 5 * 60_000;
const WEATHER_STEP_MS = 60 * 60_000;
const WORKS_STEP_MS = 5 * 60_000;
/** A pressed place lists at most this many notices: at a hub dozens of works share a point. */
const WORKS_LISTED = 12;
/** A station pressed from farther out than this is flown to, closer in the map stays where it is. */
const STATION_FLY_ZOOM = 10;
const REACH_REST_MS = 250;

const mapUrl = (path: string, at: number) =>
  `${API}/${path}?at=${encodeURIComponent(new Date(at).toISOString())}`;

const STATIONS_NEED = ["tier", "stations"] as const;

function useStations(): StationCollections {
  const on = useLayers((state) => state.on.stations);
  const day = useShownDay();
  const wanted = useAppStore(
    (state) =>
      ([1, 2, 3, 4] as const).filter((tier) => state.zoom >= STATION_LOAD_ZOOM[tier]).length,
  );
  const [reached, setReached] = useState(1);
  useEffect(() => setReached((held) => Math.max(held, wanted)), [wanted]);
  const url = (tier: StationTier) =>
    on && day !== null && reached >= tier ? mapUrl(`stations/${tier}`, day) : null;
  const first = useTimedAnswer<MapStations>(url(1), STATIONS_NEED);
  const second = useTimedAnswer<MapStations>(url(2), STATIONS_NEED);
  const third = useTimedAnswer<MapStations>(url(3), STATIONS_NEED);
  const fourth = useTimedAnswer<MapStations>(url(4), STATIONS_NEED);
  useReported("stations", on, first, (answer) => ({
    phase: "ready",
    count: answer.stations.length,
    at: answer.serviceDate,
  }));
  return useMemo(() => {
    const answers = [first.answer, second.answer, third.answer, fourth.answer];
    return Object.fromEntries(
      answers.flatMap((answer) =>
        answer ? [[answer.tier, stationCollection(answer.stations)]] : [],
      ),
    ) as StationCollections;
  }, [first.answer, second.answer, third.answer, fourth.answer]);
}

/** Tells the layer rows what the data of a layer are doing. */
function useReported<T>(
  id: DataLayer,
  on: boolean,
  held: TimedAnswer<T>,
  ready: (answer: T) => LayerData,
): void {
  const setData = useLayers((state) => state.setData);
  const { phase, answer } = held;
  useEffect(() => {
    if (!on) setData(id, NO_DATA);
    else setData(id, answer ? ready(answer) : { ...NO_DATA, phase });
  }, [id, on, phase, answer, setData]);
}

function useWarnings(): MapWarnings | null {
  const on = useLayers((state) => state.on.warnings);
  const at = useShownTime(WARNINGS_STEP_MS);
  const held = useTimedAnswer<MapWarnings>(on && at !== null ? mapUrl("warnings", at) : null, [
    "warnings",
    "levels",
    "sources",
  ]);
  useReported("warnings", on, held, (answer) => ({
    phase: answer.covered ? "ready" : "missing",
    count: answer.warnings.length,
    at: answer.at,
  }));
  return held.answer;
}

function useWeather(): MapWeather | null {
  const on = useLayers((state) => state.on.weather);
  const at = useShownTime(WEATHER_STEP_MS);
  const held = useTimedAnswer<MapWeather>(on && at !== null ? mapUrl("weather", at) : null, [
    "sites",
    "sources",
  ]);
  useReported("weather", on, held, (answer) => ({
    phase: answer.hour === null ? "missing" : "ready",
    count: answer.sites.length,
    at: answer.hour,
  }));
  return held.answer;
}

function useWorks(): MapWorks | null {
  const on = useLayers((state) => state.on.works);
  const at = useShownTime(WORKS_STEP_MS);
  const held = useTimedAnswer<MapWorks>(on && at !== null ? mapUrl("works", at) : null, [
    "notices",
    "sources",
  ]);
  useReported("works", on, held, (answer) => ({
    phase: answer.covered ? "ready" : "missing",
    count: answer.notices.length,
    at: answer.disruptionsRecordedAt ?? answer.worksRecordedAt,
  }));
  return held.answer;
}

function ReachTime({ minutes, changes }: { minutes: number; changes: number }) {
  const { journeys } = useJourneysCopy();
  return (
    <span className="num block text-ink-muted">
      {formatDuration(journeys, minutes * 60)}, {formatChanges(journeys, changes)}
    </span>
  );
}

/** The slider moves the edge on the map at once; the style itself takes it over when the slider rests. */
function useReach(map: TrainMap) {
  const answer = useReachStore((state) => state.answer);
  const minutes = useReachStore((state) => state.minutes);
  const [rested, setRested] = useState(minutes);
  const features = useMemo(() => (answer ? reachFeatures(answer) : null), [answer]);
  useEffect(() => {
    if (map.maplibre.getLayer(REACH_MARK_LAYER)) {
      map.maplibre.setFilter(REACH_MARK_LAYER, reachFilter(minutes));
    }
    const timer = setTimeout(() => setRested(minutes), REACH_REST_MS);
    return () => clearTimeout(timer);
  }, [map, minutes]);
  return useMemo(() => (features ? { features, minutes: rested } : null), [features, rested]);
}

/**
 * Ties a card to a geographic point: its window pixel on every frame the map draws, over the relief where there is
 * one, and null while the map does not show the point.
 */
function groundAnchor(
  map: TrainMap["maplibre"],
  place: { lng: number; lat: number },
): GroundAnchor {
  const at: [number, number] = [place.lng, place.lat];
  return {
    point: () => {
      if (!map.getBounds().contains(at)) return null;
      const projected = map.project(at);
      const frame = map.getCanvas().getBoundingClientRect();
      return { x: frame.left + projected.x, y: frame.top + projected.y };
    },
    watch: (listener) => {
      map.on("render", listener);
      return () => {
        map.off("render", listener);
      };
    },
  };
}

function useGroundAnchor(map: TrainMap, pick: GroundPick | null): GroundAnchor | null {
  const lng = pick?.lng;
  const lat = pick?.lat;
  return useMemo(
    () =>
      lng === undefined || lat === undefined ? null : groundAnchor(map.maplibre, { lng, lat }),
    [map, lng, lat],
  );
}

function StationName({ station }: { station: HoveredStation }) {
  return (
    <div
      aria-hidden="true"
      className="popup-surface type-caption pointer-events-none fixed z-20 -translate-x-1/2 -translate-y-full px-2 py-1 text-ink"
      style={{ left: station.x, top: station.y - 12 }}
    >
      {station.name}
      {station.reach ? <ReachTime {...station.reach} /> : null}
    </div>
  );
}

/** Draws the switched on layers on the map and answers the presses on them. */
export function MapLayers({ map }: { map: TrainMap }) {
  const locale = useLocale();
  const on = useLayers((state) => state.on);
  const weatherValue = useLayers((state) => state.weatherValue);
  const selectedStation = usePlaceStore((state) => state.station?.id ?? state.pendingStationId);
  const stations = useStations();
  const warnings = useWarnings();
  const weather = useWeather();
  const works = useWorks();
  const reach = useReach(map);
  const [hovered, setHovered] = useState<HoveredStation | null>(null);
  const [pick, setPick] = useState<GroundPick | null>(null);
  const [worksPick, setWorksPick] = useState<GroundPick | null>(null);
  const shownWarnings = useMemo(() => warningPickOf(pick, warnings), [pick, warnings]);
  const shownWorks = useMemo(
    () => worksPickOf(worksPick, works?.covered ? works : null, WORKS_LISTED),
    [worksPick, works],
  );

  const warningAnchor = useGroundAnchor(map, pick);
  const worksAnchor = useGroundAnchor(map, worksPick);
  const focusMap = () => map.maplibre.getCanvas().focus({ preventScroll: true });

  const drawnWarnings = useMemo(
    () => (warnings ? warningFeatures(warnings, locale) : null),
    [warnings, locale],
  );
  const drawnWeather = useMemo(
    () => (weather ? weatherFeatures(weather, weatherValue, locale) : null),
    [weather, weatherValue, locale],
  );

  const drawnWorks = useMemo(() => (works ? worksFeatures(works) : null), [works]);

  useEffect(() => {
    map.setOverlay(
      composeOverlay({
        origin: window.location.origin,
        on,
        stations,
        selectedStation,
        warnings: drawnWarnings,
        weather: drawnWeather,
        weatherValue,
        works: drawnWorks,
        reach,
      }),
    );
  }, [
    map,
    on,
    stations,
    selectedStation,
    drawnWarnings,
    drawnWeather,
    weatherValue,
    drawnWorks,
    reach,
  ]);

  useEffect(() => {
    const moved = () => setHovered(null);
    map.maplibre.setMissingStyleImageResolver((id) => addWeatherPill(map.maplibre, id));
    map.maplibre.on("movestart", moved);
    return () => {
      map.maplibre.setMissingStyleImageResolver(null);
      map.maplibre.off("movestart", moved);
    };
  }, [map]);

  useEffect(() => {
    const coarse = window.matchMedia("(pointer: coarse)");
    map.setGroundTargets(
      groundTargets(
        map.maplibre,
        {
          station: ({ id }) => {
            setPick(null);
            setWorksPick(null);
            useAppStore.getState().select(null);
            loadStation(
              id,
              { fly: map.maplibre.getZoom() < STATION_FLY_ZOOM },
              browserApplyStores(),
            );
          },
          reached: ({ id }) => {
            setPick(null);
            setWorksPick(null);
            void openReachJourney(id);
          },
          warnings: (ids, point) => {
            setWorksPick(null);
            setPick({ ids, ...map.maplibre.unproject([point.x, point.y]) });
          },
          works: (ids, point) => {
            setPick(null);
            setWorksPick({ ids, ...map.maplibre.unproject([point.x, point.y]) });
          },
          nothing: () => {
            setPick(null);
            setWorksPick(null);
          },
          hover: (next) =>
            setHovered((held) =>
              held?.name === next?.name && held?.x === next?.x && held?.y === next?.y ? held : next,
            ),
        },
        () => coarse.matches,
      ),
    );
    return () => {
      map.setGroundTargets(undefined);
      setHovered(null);
    };
  }, [map]);

  useEffect(() => {
    if (!on.warnings) setPick(null);
  }, [on.warnings]);

  useEffect(() => {
    if (!works?.covered) setWorksPick(null);
  }, [works]);

  return (
    <>
      {hovered && (on.stations || hovered.reach) ? <StationName station={hovered} /> : null}
      {shownWorks && works && worksAnchor ? (
        <WorksCard
          pick={shownWorks}
          answer={works}
          anchor={worksAnchor}
          onClose={() => {
            setWorksPick(null);
            focusMap();
          }}
          onAway={focusMap}
        />
      ) : null}
      {shownWarnings && warningAnchor ? (
        <WarningCard
          pick={shownWarnings}
          anchor={warningAnchor}
          onClose={() => {
            setPick(null);
            focusMap();
          }}
          onAway={focusMap}
        />
      ) : null}
    </>
  );
}
