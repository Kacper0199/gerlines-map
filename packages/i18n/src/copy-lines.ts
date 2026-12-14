import type { Locale } from "./locale.ts";
import { m } from "./paraglide/messages.js";

export function createLinesCopy(locale: Locale) {
  const o = { locale };
  return {
    line: m.lines_line({}, o),
    loading: m.lines_loading({}, o),
    failed: m.lines_failed({}, o),
    notFound: m.lines_not_found({}, o),
    notConfigured: m.lines_not_configured({}, o),
    rateLimited: m.lines_rate_limited({}, o),
    retry: m.lines_retry({}, o),
    to: (from: string, to: string) => m.lines_to({ from, to }, o),
    towards: (name: string) => m.lines_towards({ name }, o),
    directionLabel: m.lines_direction_label({}, o),
    facts: {
      length: m.lines_fact_length({}, o),
      stops: m.lines_fact_stops({}, o),
      runs: m.lines_fact_runs({}, o),
      headway: m.lines_fact_headway({}, o),
    },
    km: (value: string) => m.lines_km({ value }, o),
    minutes: (value: string) => m.lines_minutes({ value }, o),
    percent: (value: string) => m.lines_percent({ value }, o),
    frame: m.lines_frame({}, o),
    flip: m.lines_flip({}, o),
    bands: {
      title: m.lines_bands_title({}, o),
      metricLabel: m.lines_metric_label({}, o),
      metrics: {
        shares: m.lines_band_metric_shares({}, o),
        minutes: m.lines_band_metric_minutes({}, o),
      },
      infoLabel: m.lines_band_info_label({}, o),
      info: {
        shares: m.lines_band_info_shares({}, o),
        minutes: m.lines_band_info_minutes({}, o),
      },
      period: (from: string, to: string, days: string) => m.lines_period({ from, to, days }, o),
      minRuns: (count: string) => m.lines_min_runs({ count }, o),
      known: (known: string, total: string) => m.lines_band_known({ known, total }, o),
      fullHeight: m.lines_full_height({}, o),
      key: {
        shares: [m.lines_band_key_lose({}, o), m.lines_band_key_gain({}, o)] as const,
        minutes: [m.lines_band_key_lost({}, o), m.lines_band_key_made({}, o)] as const,
      },
      legend: { missing: m.lines_legend_missing({}, o) },
      readout: {
        runs: m.lines_band_runs({}, o),
        lose: m.lines_band_key_lose({}, o),
        gain: m.lines_band_key_gain({}, o),
        mean: m.lines_band_mean({}, o),
        timetableSpeed: m.lines_band_timetable_speed({}, o),
      },
      runs: (count: string) => m.lines_section_runs({ count }, o),
      tooFew: (count: string) => m.lines_section_too_few({ count }, o),
      noRuns: m.lines_section_none({}, o),
      losing: (percent: string) => m.lines_value_losing({ percent }, o),
      shares: (losing: string, gaining: string) =>
        m.lines_band_value_shares({ losing, gaining }, o),
      mean: (mean: string) => m.lines_band_value_minutes({ mean }, o),
      showSections: m.lines_sections_show({}, o),
      hideSections: m.lines_sections_hide({}, o),
      sectionsLabel: m.lines_sections_label({}, o),
      standsOut: m.lines_stands_out({}, o),
      skylineLabel: m.lines_skyline_label({}, o),
      noMap: m.lines_no_map({}, o),
      noProfile: (count: string) => m.lines_no_profile({ count }, o),
      failed: m.lines_profile_failed({}, o),
      loading: m.lines_profile_loading({}, o),
    },
    diagram: {
      timetable: m.lines_run_timetable({}, o),
      none: m.lines_runs_none({}, o),
      capped: (shown: string, total: string) => m.lines_trips_capped({ shown, total }, o),
      failed: m.lines_trips_failed({}, o),
      loading: m.lines_trips_loading({}, o),
    },
    underway: {
      title: m.lines_underway_title({}, o),
      none: (time: string) => m.lines_underway_none({ time }, o),
      open: (train: string, destination: string) =>
        m.lines_underway_open({ train, destination }, o),
      between: (from: string, to: string) => m.lines_underway_between({ from, to }, o),
      notPlaced: m.lines_trains_not_placed({}, o),
    },
    sources: m.lines_sources({}, o),
    explorer: {
      search: m.lines_explorer_search({}, o),
      hint: m.lines_explorer_hint({}, o),
      category: m.lines_filter_category({}, o),
      all: m.lines_filter_all({}, o),
      land: m.lines_filter_land({}, o),
      allLands: m.lines_filter_all_lands({}, o),
      running: m.lines_filter_running({}, o),
      sortLabel: m.lines_sort_label({}, o),
      sorts: {
        relevance: m.lines_sort_relevance({}, o),
        name: m.lines_sort_name({}, o),
        trips: m.lines_sort_trips({}, o),
        length: m.lines_sort_length({}, o),
      },
      total: (count: string) => m.lines_total({ count }, o),
      showAll: (count: string) => m.lines_show_all({ count }, o),
      rowRuns: (count: string) => m.lines_row_runs({ count }, o),
      rowOpen: (name: string, from: string, to: string) => m.lines_row_open({ name, from, to }, o),
      none: m.lines_none({}, o),
      more: m.lines_more({}, o),
      shown: (count: string) => m.lines_shown({ count }, o),
      loading: m.lines_list_loading({}, o),
      failed: m.lines_list_failed({}, o),
      exploreAll: m.lines_explore_all({}, o),
      drawerSummary: (count: string) => m.lines_drawer_summary({ count }, o),
    },
    pickTrain: {
      search: m.lines_pick_train_search({}, o),
      label: m.lines_pick_train_label({}, o),
      labelLiveOut: m.outage_pick_train_label({}, o),
      summary: (count: string) => m.lines_pick_train_summary({ count }, o),
      none: m.lines_pick_train_none({}, o),
      failed: m.lines_pick_train_failed({}, o),
      loading: m.lines_pick_train_loading({}, o),
      open: (train: string, destination: string) =>
        m.lines_pick_train_open({ train, destination }, o),
      sorts: {
        category: m.lines_pick_sort_category({}, o),
        delay: m.lines_pick_sort_delay({}, o),
        departure: m.lines_pick_sort_departure({}, o),
      },
      next: (stop: string, time: string) => m.lines_pick_next({ stop, time }, o),
      offMap: m.lines_pick_off_map({}, o),
      offMapAbout: (train: string) => m.lines_pick_off_map_about({ train }, o),
      offMapWhy: m.lines_pick_off_map_why({}, o),
    },
    pickStation: {
      search: m.lines_pick_station_search({}, o),
      label: m.lines_pick_station_label({}, o),
      sorts: {
        size: m.lines_pick_station_size({}, o),
        name: m.lines_pick_station_name({}, o),
      },
      trains: (count: string) => m.lines_pick_station_trains({ count }, o),
      column: m.lines_pick_station_column({}, o),
      none: m.lines_pick_station_none({}, o),
      failed: m.lines_pick_station_failed({}, o),
      loading: m.lines_pick_station_loading({}, o),
      open: (name: string) => m.lines_pick_station_open({ name }, o),
    },
  };
}

export type LinesCopy = ReturnType<typeof createLinesCopy>;

const cache = new Map<Locale, LinesCopy>();

export function linesCopyFor(locale: Locale): LinesCopy {
  let copy = cache.get(locale);
  if (copy === undefined) {
    copy = createLinesCopy(locale);
    cache.set(locale, copy);
  }
  return copy;
}
