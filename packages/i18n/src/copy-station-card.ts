import type { Locale } from "./locale.ts";
import { m } from "./paraglide/messages.js";

export function createStationCardCopy(locale: Locale) {
  const o = { locale };
  return {
    loading: m.stationcard_loading({}, o),
    failed: m.stationcard_failed({}, o),
    noData: m.stationcard_no_data({}, o),
    warnings: m.stationcard_warnings({}, o),
    warningsNone: m.stationcard_warnings_none({}, o),
    warningsNoneBody: m.stationcard_warnings_none_body({}, o),
    warningsGap: m.stationcard_warnings_gap({}, o),
    warningMore: m.stationcard_warning_more({}, o),
    weather: m.stationcard_weather({}, o),
    weatherNone: m.stationcard_weather_none({}, o),
    temperature: m.stationcard_temperature({}, o),
    gust: m.stationcard_gust({}, o),
    rain: m.stationcard_rain({}, o),
    snow: m.stationcard_snow({}, o),
    site: (time: string, site: string, km: string) => m.stationcard_site({ time, site, km }, o),
    forecast: m.stationcard_forecast({}, o),
    forecastRun: (time: string, point: string) => m.stationcard_forecast_run({ time, point }, o),
    forecastPast: m.stationcard_forecast_past({}, o),
    forecastAbout: m.station_forecast_about({}, o),
    linesOther: m.station_lines_other({}, o),
    linesMore: (count: number) => m.station_lines_more({ count }, o),
    forecastNone: m.stationcard_forecast_none({}, o),
    forecastText: (low: string, high: string, rain: string, gust: string) =>
      m.stationcard_forecast_text({ low, high, rain, gust }, o),
    causes: m.stationcard_causes({}, o),
    causesCount: (count: number) => m.stationcard_causes_count({ count }, o),
    causesWindow: (from: string, to: string) => m.stationcard_causes_window({ from, to }, o),
    causesNone: m.stationcard_causes_none({}, o),
    causesGap: m.stationcard_causes_gap({}, o),
    lifts: m.stationcard_lifts({}, o),
    liftsWorking: (working: string, all: string) =>
      m.stationcard_lifts_working({ working, all }, o),
    liftsLift: m.stationcard_lifts_lift({}, o),
    liftsEscalator: m.stationcard_lifts_escalator({}, o),
    liftsOf: (all: string) => m.stationcard_lifts_of({ all }, o),
    liftsBroken: (time: string) => m.stationcard_lifts_broken({ time }, o),
    liftsUnknown: (time: string) => m.stationcard_lifts_unknown({ time }, o),
    liftsResume: (day: string) => m.stationcard_lifts_resume({ day }, o),
    liftsNone: m.stationcard_lifts_none({}, o),
    punctuality: m.stationcard_punctuality({}, o),
    punctualityBody: m.stationcard_punctuality_body({}, o),
    punctualityNone: m.stationcard_punctuality_none({}, o),
    punctualityCell: (day: string, from: string, to: string, share: string, count: string) =>
      m.stationcard_punctuality_cell({ day, from, to, share, count }, o),
    punctualityEmpty: (day: string, from: string, to: string) =>
      m.stationcard_punctuality_empty({ day, from, to }, o),
    punctualityLow: m.stationcard_punctuality_low({}, o),
    punctualityHigh: m.stationcard_punctuality_high({}, o),
    allStats: m.stationcard_all_stats({}, o),
  };
}

export type StationCardCopy = ReturnType<typeof createStationCardCopy>;

const cache = new Map<Locale, StationCardCopy>();

export function stationCardCopyFor(locale: Locale): StationCardCopy {
  let copy = cache.get(locale);
  if (copy === undefined) {
    copy = createStationCardCopy(locale);
    cache.set(locale, copy);
  }
  return copy;
}
