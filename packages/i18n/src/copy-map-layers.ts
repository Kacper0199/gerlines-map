import type { Locale } from "./locale.ts";
import { m } from "./paraglide/messages.js";

export function createMapLayersCopy(locale: Locale) {
  const o = { locale };
  return {
    title: m.maplayer_title({}, o),
    loading: m.maplayer_loading({}, o),
    missing: m.maplayer_missing({}, o),
    error: m.maplayer_error({}, o),
    sourceDwd: m.maplayer_source_dwd({}, o),
    privacyLayers: m.maplayer_privacy_layers({}, o),
    privacyWeather: m.maplayer_privacy_weather({}, o),
    rail: {
      label: m.maplayer_rail({}, o),
      fewer: m.maplayer_rail_fewer({}, o),
      more: m.maplayer_rail_more({}, o),
      note: (date: string) => m.maplayer_rail_note({ date }, o),
      about: m.maplayer_rail_about({}, o),
    },
    stations: {
      label: m.maplayer_stations({}, o),
      main: m.maplayer_stations_main({}, o),
      regional: m.maplayer_stations_regional({}, o),
      local: m.maplayer_stations_local({}, o),
      note: m.maplayer_stations_note({}, o),
      about: m.maplayer_stations_about({}, o),
    },
    warnings: {
      label: m.maplayer_warnings({}, o),
      levels: [
        m.maplayer_level_minor({}, o),
        m.maplayer_level_moderate({}, o),
        m.maplayer_level_severe({}, o),
        m.maplayer_level_extreme({}, o),
      ] as const,
      count: (count: string, time: string) => m.maplayer_warnings_count({ count, time }, o),
      none: (time: string) => m.maplayer_warnings_none({ time }, o),
    },
    weather: {
      label: m.maplayer_weather({}, o),
      value: m.maplayer_weather_value({}, o),
      values: {
        temperature: m.maplayer_weather_temperature({}, o),
        gust: m.maplayer_weather_gust({}, o),
        precipitation: m.maplayer_weather_precipitation({}, o),
      },
      units: {
        temperature: m.maplayer_weather_unit_temperature({}, o),
        gust: m.maplayer_weather_unit_gust({}, o),
        precipitation: m.maplayer_weather_unit_precipitation({}, o),
      },
      at: (count: string, time: string) => m.maplayer_weather_at({ count, time }, o),
    },
    works: {
      label: m.maplayer_works({}, o),
      kinds: {
        works: m.maplayer_works_kind_works({}, o),
        disruption: m.maplayer_works_kind_disruption({}, o),
      },
      severe: m.maplayer_works_severe({}, o),
      count: (count: string, time: string) => m.maplayer_works_count({ count, time }, o),
      missing: m.maplayer_works_missing({}, o),
      source: (sources: string) => m.maplayer_works_source({ sources }, o),
      heading: m.maplayer_works_heading({}, o),
      close: m.maplayer_works_close({}, o),
      section: (from: string, to: string) => m.maplayer_works_section({ from, to }, o),
      lines: (lines: string) => m.maplayer_works_lines({ lines }, o),
      hours: (from: string, to: string) => m.maplayer_works_hours({ from, to }, o),
      openEnd: (from: string) => m.maplayer_works_open_end({ from }, o),
      recorded: (time: string) => m.maplayer_works_recorded({ time }, o),
      categories: {
        construction: m.maplayer_works_category_construction({}, o),
        track: m.maplayer_works_category_track({}, o),
        bridge: m.maplayer_works_category_bridge({}, o),
        switch: m.maplayer_works_category_switch({}, o),
        signal: m.maplayer_works_category_signal({}, o),
        interlocking: m.maplayer_works_category_interlocking({}, o),
        crossing: m.maplayer_works_category_crossing({}, o),
        overhead: m.maplayer_works_category_overhead({}, o),
        vehicle: m.maplayer_works_category_vehicle({}, o),
        staff: m.maplayer_works_category_staff({}, o),
      },
      effects: {
        closure: m.maplayer_works_effect_closure({}, o),
        cancelled: m.maplayer_works_effect_cancelled({}, o),
        partly_cancelled: m.maplayer_works_effect_partly_cancelled({}, o),
        diversion: m.maplayer_works_effect_diversion({}, o),
        slower: m.maplayer_works_effect_slower({}, o),
        opposite_track: m.maplayer_works_effect_opposite_track({}, o),
        held: m.maplayer_works_effect_held({}, o),
        other_times: m.maplayer_works_effect_other_times({}, o),
        other: m.maplayer_works_effect_other({}, o),
      },
    },
    warning: {
      heading: m.maplayer_warning_heading({}, o),
      close: m.maplayer_warning_close({}, o),
      closeShort: m.maplayer_warning_close_short({}, o),
      level: (level: string, rank: string) => m.maplayer_warning_level({ level, rank }, o),
      until: (from: string, to: string) => m.maplayer_warning_until({ from, to }, o),
      from: (from: string) => m.maplayer_warning_from({ from }, o),
      heights: (low: string, high: string) => m.maplayer_warning_heights({ low, high }, o),
      above: (low: string) => m.maplayer_warning_above({ low }, o),
      below: (high: string) => m.maplayer_warning_below({ high }, o),
      issued: (time: string) => m.maplayer_warning_issued({ time }, o),
    },
  };
}

export type MapLayersCopy = ReturnType<typeof createMapLayersCopy>;

const cache = new Map<Locale, MapLayersCopy>();

export function mapLayersCopyFor(locale: Locale): MapLayersCopy {
  let copy = cache.get(locale);
  if (copy === undefined) {
    copy = createMapLayersCopy(locale);
    cache.set(locale, copy);
  }
  return copy;
}
