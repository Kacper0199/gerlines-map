import {
  type StationWeather,
  WEATHER_PARAMETERS,
  WEATHER_SITE_ROLES,
  WEATHER_STATUSES,
  type WeatherValue,
} from "@gerlines/schema/signals";
import { iso } from "../signals/serialise.ts";
import { displayOf, sourceBlock } from "../signals/sources.ts";
import type { SignalStore, WeatherRow } from "../signals/store.ts";

export type WeatherSiteRole = (typeof WEATHER_SITE_ROLES)[number];

export const WEATHER_SOURCE = "dwd-cdc-observations";

const UNITS: Readonly<Record<WeatherValue["parameter"], WeatherValue["unit"]>> = {
  temperature_c: "°C",
  precipitation_mm: "mm",
  gust_m_s: "m/s",
  snow_depth_cm: "cm",
};

const PERIODS: Readonly<Record<WeatherValue["parameter"], WeatherValue["period"]>> = {
  temperature_c: "instant",
  precipitation_mm: "hour",
  gust_m_s: "hour",
  snow_depth_cm: "day_reading",
};

function oneOf<T extends string>(values: readonly T[], value: string | null): T | null {
  return values.includes(value as T) ? (value as T) : null;
}

/**
 * One value of the read: the number only with status `value` (a suspect value is said to be suspect, never given as
 * a number), and nothing of a source that may not be shown (`not_shown`).
 */
function siteOf(row: WeatherRow, role: WeatherSiteRole | null): WeatherValue["site"] {
  if (row.site_id === null || role === null) return null;
  return {
    id: row.site_id,
    name: row.site_name,
    role,
    distanceM: row.distance_m === null ? null : Math.round(Number(row.distance_m)),
    heightDifferenceM:
      row.height_diff_m === null ? null : Math.round(Number(row.height_diff_m) * 10) / 10,
  };
}

function shownAt(value: string | null, at: Date): string | null {
  return value === null || Date.parse(value) > at.getTime() ? null : value;
}

export function weatherValue(row: WeatherRow, at: Date): WeatherValue | null {
  const parameter = oneOf(WEATHER_PARAMETERS, row.parameter);
  if (parameter === null) return null;
  const hidden = row.source_id !== null && displayOf(row.source_id) === "model_only";
  const status = hidden ? "not_shown" : (oneOf(WEATHER_STATUSES, row.status) ?? "no_hour");
  const role = hidden ? null : oneOf(WEATHER_SITE_ROLES, row.site_role);
  const available = iso(row.available_at);
  return {
    parameter,
    status,
    value: status === "value" && row.value !== null ? Number(row.value) : null,
    unit: UNITS[parameter],
    period: PERIODS[parameter],
    quality: hidden || row.quality === null ? null : Number(row.quality),
    observedAt: iso(row.observed_at),
    site: siteOf(row, role),
    availableAt: hidden ? null : shownAt(available, at),
    markedBy: status === "suspect" ? "own_rule" : null,
  };
}

function noReference(parameter: WeatherValue["parameter"]): WeatherValue {
  return {
    parameter,
    status: "no_reference",
    value: null,
    unit: UNITS[parameter],
    period: PERIODS[parameter],
    quality: null,
    observedAt: null,
    site: null,
    availableAt: null,
    markedBy: null,
  };
}

/**
 * The hourly weather of a station through `weather_at_stop_place`; null for an unknown station. `knownBy` leaves out
 * what became known after it; null reads every file held, also when the process's clock stands before its fetch.
 */
export async function stationWeather(
  store: SignalStore,
  id: string,
  hour: Date,
  at: Date,
  knownBy: Date | null,
): Promise<StationWeather | null> {
  const row = await store.station(id);
  if (!row) return null;
  const [feed, span] = await Promise.all([
    store.referenceFeed(id, "weather"),
    store.weatherSpan(knownBy),
  ]);
  const rows = feed === null ? [] : await store.weather(feed, id, hour, knownBy);
  const byParameter = new Map(
    rows.flatMap((weather) => {
      const value = weatherValue(weather, at);
      return value ? [[value.parameter, value] as const] : [];
    }),
  );
  const block = sourceBlock(WEATHER_SOURCE, shownAt(iso(span.known_at), at));
  return {
    station: { id: row.stop_place_id, name: row.name, eva: row.eva },
    at: at.toISOString(),
    hour: hour.toISOString(),
    feedVersionId: feed,
    values: WEATHER_PARAMETERS.map(
      (parameter) => byParameter.get(parameter) ?? noReference(parameter),
    ),
    sources: block ? [block] : [],
    coverage: {
      filledBy: "files",
      live: false,
      from: iso(span.first_at),
      to: iso(span.last_at),
      covered: feed !== null,
      reason: feed === null ? "no_reference_areas" : null,
    },
  };
}
