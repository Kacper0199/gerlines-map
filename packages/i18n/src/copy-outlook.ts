import { type StatsPageCopy, statsCopyFor } from "./copy-stats.ts";
import type { Locale } from "./locale.ts";
import { m } from "./paraglide/messages.js";

/** The strings of the statistics panel's history charts, outlook and track record, loaded with that panel. */
export function createOutlookCopy(locale: Locale) {
  const o = { locale };
  return {
    tabs: {
      label: m.outlook_tabs_label({}, o),
      history: m.outlook_tabs_history({}, o),
      outlook: m.outlook_tabs_outlook({}, o),
      record: m.outlook_tabs_record({}, o),
    },
    loading: m.outlook_loading({}, o),
    retry: m.outlook_retry({}, o),
    method: m.outlook_method({}, o),
    sources: m.outlook_sources({}, o),
    errors: {
      "not-configured": m.outlook_errors_not_configured({}, o),
      "rate-limited": m.outlook_errors_rate_limited({}, o),
      invalid: m.outlook_errors_invalid({}, o),
      "not-found": m.outlook_errors_not_found({}, o),
      unavailable: m.outlook_errors_unavailable({}, o),
      unreachable: m.outlook_errors_unreachable({}, o),
      timeout: m.outage_stats_timeout({}, o),
      unreadable: m.outlook_errors_unreadable({}, o),
    },
    reasons: {
      artefact_missing: m.outlook_reasons_artefact_missing({}, o),
      artefact_invalid: m.outlook_reasons_artefact_invalid({}, o),
      registry_mismatch: m.outlook_reasons_registry_mismatch({}, o),
      not_shown: m.outlook_reasons_not_shown({}, o),
    },
    groups: {
      germany: m.outlook_groups_germany({}, o),
      long_distance: m.outlook_groups_long_distance({}, o),
      regional: m.outlook_groups_regional({}, o),
      sbahn: m.outlook_groups_sbahn({}, o),
    },
    rhythm: {
      river: m.outlook_rhythm_river({}, o),
      riverNote: m.outlook_rhythm_river_note({}, o),
      late6: m.outlook_rhythm_late6({}, o),
      late16: m.outlook_rhythm_late16({}, o),
      cancelled: m.outlook_rhythm_cancelled({}, o),
      observed: m.outlook_rhythm_observed({}, o),
      punctual: m.outlook_rhythm_punctual({}, o),
      worst: (hour: string, share: string) => m.outlook_rhythm_worst({ hour, share }, o),
      grid: m.outlook_rhythm_grid({}, o),
      gridNote: m.outlook_rhythm_grid_note({}, o),
      gridHint: m.outlook_rhythm_grid_hint({}, o),
      hour: m.outlook_rhythm_hour({}, o),
      covered: (known: string, total: string) => m.outlook_rhythm_covered({ known, total }, o),
      days: m.outlook_rhythm_days({}, o),
      weekday: m.outlook_rhythm_weekday({}, o),
    },
    scale: {
      from: (share: string) => m.outlook_scale_from({ share }, o),
      under: (share: string) => m.outlook_scale_under({ share }, o),
      few: m.outlook_scale_few({}, o),
      missing: m.outlook_scale_missing({}, o),
    },
    year: {
      title: m.outlook_year_title({}, o),
      note: m.outlook_year_note({}, o),
      noteOwn: m.outlook_year_note_own({}, o),
      hint: m.outlook_year_hint({}, o),
      finals: m.outlook_year_finals({}, o),
      finalsNote: m.outlook_year_finals_note({}, o),
      count: (days: string, total: string) => m.outlook_year_count({ days, total }, o),
      partial: m.outlook_year_partial({}, o),
      worst: (day: string, share: string) => m.outlook_year_worst({ day, share }, o),
      source: m.outlook_year_source({}, o),
      own: m.outlook_year_own({}, o),
    },
    tables: {
      lands: m.outlook_tables_lands({}, o),
      landsNote: m.outlook_tables_lands_note({}, o),
      stations: m.outlook_tables_stations({}, o),
      stationsNote: m.outlook_tables_stations_note({}, o),
      stationsLong: m.outlook_tables_stations_long({}, o),
      land: m.outlook_tables_land({}, o),
      station: m.outlook_tables_station({}, o),
      punctual: m.outlook_tables_punctual({}, o),
      cancelled: m.outlook_tables_cancelled({}, o),
      mean: m.outlook_tables_mean({}, o),
      sort: (column: string) => m.outlook_tables_sort({ column }, o),
      more: m.outlook_tables_more({}, o),
      less: m.outlook_tables_less({}, o),
    },
    hero: {
      split: m.outlook_hero_split({}, o),
    },
    fan: {
      title: m.outlook_fan_title({}, o),
      titleToday: m.outlook_fan_title_today({}, o),
      titleTomorrow: m.outlook_fan_title_tomorrow({}, o),
      titleDay: (day: string) => m.outlook_fan_title_day({ day }, o),
      measure: m.outlook_fan_measure({}, o),
      expected: m.outlook_fan_expected({}, o),
      range: (low: string, high: string) => m.outlook_fan_range({ low, high }, o),
      untouched: (hits: string, days: string, from: string, to: string) =>
        m.outlook_fan_untouched({ hits, days, from, to }, o),
      usual: (share: string) => m.outlook_fan_usual({ share }, o),
      worse: (chance: string, share: string) => m.outlook_fan_worse({ chance, share }, o),
      origin: (last: string, day: string) => m.outlook_fan_origin({ last, day }, o),
      none: m.outlook_fan_none({}, o),
      chart: m.outlook_fan_chart({}, o),
      otherDay: m.outlook_fan_other_day({}, o),
      hint: m.outlook_fan_hint({}, o),
      outcome: m.outlook_fan_outcome({}, o),
      median: m.outlook_fan_median({}, o),
      forecast: m.outlook_fan_forecast({}, o),
      band80: m.outlook_fan_band80({}, o),
      band50: m.outlook_fan_band50({}, o),
      miss: m.outlook_fan_miss({}, o),
      inside: m.outlook_fan_inside({}, o),
      hits: (hits: string, days: string) => m.outlook_fan_hits({ hits, days }, o),
      hitsNote: m.outlook_fan_hits_note({}, o),
      error: (model: string, naive: string, days: string) =>
        m.outlook_fan_error({ model, naive, days }, o),
      arrivals: m.outlook_fan_arrivals({}, o),
      day: m.outlook_fan_day({}, o),
      noForecast: m.outlook_fan_no_forecast({}, o),
    },
    transfer: {
      title: m.outlook_transfer_title({}, o),
      note: m.outlook_transfer_note({}, o),
      from: m.outlook_transfer_from({}, o),
      to: m.outlook_transfer_to({}, o),
      size: m.outlook_transfer_size({}, o),
      sizes: {
        small: m.outlook_transfer_sizes_small({}, o),
        medium: m.outlook_transfer_sizes_medium({}, o),
        large: m.outlook_transfer_sizes_large({}, o),
        hub: m.outlook_transfer_sizes_hub({}, o),
      },
      arrivals: (least: string, most: string) => m.outlook_transfer_arrivals({ least, most }, o),
      arrivalsFrom: (least: string) => m.outlook_transfer_arrivals_from({ least }, o),
      minutes: m.outlook_transfer_minutes({}, o),
      planned: (minutes: string) => m.outlook_transfer_planned({ minutes }, o),
      held: m.outlook_transfer_held({}, o),
      pairs: m.outlook_transfer_pairs({}, o),
      answer: (needs: string, pairs: string) => m.outlook_transfer_answer({ needs, pairs }, o),
      notShown: m.outlook_transfer_not_shown({}, o),
      chart: m.outlook_transfer_chart({}, o),
      axis: m.outlook_transfer_axis({}, o),
      hatched: m.outlook_transfer_hatched({}, o),
      shown: (shown: string, cells: string) => m.outlook_transfer_shown({ shown, cells }, o),
      gaps: (archive: string, later: string) => m.outlook_transfer_gaps({ archive, later }, o),
      failedLater: (failed: string, passed: string) =>
        m.outlook_transfer_failed_later({ failed, passed }, o),
      recipe: (share: string) => m.outlook_transfer_recipe({ share }, o),
      window: (from: string, to: string) => m.outlook_transfer_window({ from, to }, o),
      limitsShort: m.outlook_transfer_limits_short({}, o),
      limits: m.outlook_transfer_limits({}, o),
    },
    weather: {
      title: m.outlook_weather_title({}, o),
      noteShort: m.outlook_weather_note_short({}, o),
      note: m.outlook_weather_note({}, o),
      label: m.outlook_weather_label({}, o),
      axis: m.outlook_weather_axis({}, o),
      interval: m.outlook_weather_interval({}, o),
      against: (reference: string) => m.outlook_weather_against({ reference }, o),
      variables: {
        temperature: m.outlook_weather_variables_temperature({}, o),
        precipitation: m.outlook_weather_variables_precipitation({}, o),
        snow: m.outlook_weather_variables_snow({}, o),
        gust: m.outlook_weather_variables_gust({}, o),
      },
      above: (value: string, unit: string) => m.outlook_weather_above({ value, unit }, o),
      below: (value: string, unit: string) => m.outlook_weather_below({ value, unit }, o),
      between: (from: string, to: string, unit: string) =>
        m.outlook_weather_between({ from, to, unit }, o),
      dry: m.outlook_weather_dry({}, o),
      noSnow: m.outlook_weather_no_snow({}, o),
      notShown: (count: string, total: string) => m.outlook_weather_not_shown({ count, total }, o),
      notShownNote: m.outlook_weather_not_shown_note({}, o),
      arrivals: m.outlook_weather_arrivals({}, o),
      days: m.outlook_weather_days({}, o),
      window: (from: string, to: string) => m.outlook_weather_window({ from, to }, o),
      empty: m.outlook_weather_empty({}, o),
    },
    duration: {
      title: m.outlook_duration_title({}, o),
      history: m.outlook_duration_history({}, o),
      note: (from: string, to: string) => m.outlook_duration_note({ from, to }, o),
      what: (stations: string) => m.outlook_duration_what({ stations }, o),
      persons: m.outlook_duration_persons({}, o),
      median: m.outlook_duration_median({}, o),
      half: m.outlook_duration_half({}, o),
      p90: m.outlook_duration_p90({}, o),
      thirdTitle: m.outlook_duration_third_title({}, o),
      thirdWhere: (stations: string, arrivals: string) =>
        m.outlook_duration_third_where({ stations, arrivals }, o),
      thirdRead: (share: string, half: string, most: string) =>
        m.outlook_duration_third_read({ share, half, most }, o),
      thirdShort: m.outlook_duration_third_short({}, o),
      thirdLimit: m.outlook_duration_third_limit({}, o),
      runs: m.outlook_duration_runs({}, o),
      curve: m.outlook_duration_curve({}, o),
      after: (time: string) => m.outlook_duration_after({ time }, o),
      list: m.outlook_duration_list({}, o),
      listNote: m.outlook_duration_list_note({}, o),
      families: m.outlook_duration_families({}, o),
      notShown: (count: string) => m.outlook_duration_not_shown({ count }, o),
      notShownNote: m.outlook_duration_not_shown_note({}, o),
    },
    time: {
      min: (minutes: string) => m.outlook_time_min({ minutes }, o),
      h: (hours: string) => m.outlook_time_h({ hours }, o),
      hmin: (hours: string, minutes: string) => m.outlook_time_hmin({ hours, minutes }, o),
    },
    record: {
      title: m.outlook_record_title({}, o),
      intro: m.outlook_record_intro({}, o),
      state: {
        may_be_shown: m.outlook_record_state_may_be_shown({}, o),
        collecting: m.outlook_record_state_collecting({}, o),
        not_shown: m.outlook_record_state_not_shown({}, o),
      },
      group: {
        may_be_shown: m.outlook_record_group_may_be_shown({}, o),
        collecting: m.outlook_record_group_collecting({}, o),
        not_shown: m.outlook_record_group_not_shown({}, o),
      },
      why: m.outlook_record_why({}, o),
      checks: m.outlook_record_checks({}, o),
      result: {
        passed: m.outlook_record_result_passed({}, o),
        failed: m.outlook_record_result_failed({}, o),
        not_enough_data: m.outlook_record_result_not_enough_data({}, o),
        not_run: m.outlook_record_result_not_run({}, o),
      },
      window: (from: string, to: string) => m.outlook_record_window({ from, to }, o),
      detail: m.outlook_record_detail({}, o),
      misses: m.outlook_record_misses({}, o),
      empty: m.outlook_record_empty({}, o),
    },
    check: {
      reference: m.outlook_check_reference({}, o),
      calibration: m.outlook_check_calibration({}, o),
      range: m.outlook_check_range({}, o),
      untouched: m.outlook_check_untouched({}, o),
      enough: m.outlook_check_enough({}, o),
      chance: m.outlook_check_chance({}, o),
      placebo: m.outlook_check_placebo({}, o),
      seasons: m.outlook_check_seasons({}, o),
      live: m.outlook_check_live({}, o),
      other: m.outlook_check_other({}, o),
    },
    model: {
      "weather-delay": {
        title: m.outlook_model_weather_delay_title({}, o),
        text: m.outlook_model_weather_delay_text({}, o),
      },
      e1: {
        title: m.outlook_model_e1_title({}, o),
        text: m.outlook_model_e1_text({}, o),
      },
      "network-outlook": {
        title: m.outlook_model_network_outlook_title({}, o),
        text: m.outlook_model_network_outlook_text({}, o),
      },
      "line-outlook": {
        title: m.outlook_model_line_outlook_title({}, o),
        text: m.outlook_model_line_outlook_text({}, o),
      },
      "punctuality-outlook": {
        title: m.outlook_model_punctuality_outlook_title({}, o),
        text: m.outlook_model_punctuality_outlook_text({}, o),
      },
      "transfer-success": {
        title: m.outlook_model_transfer_success_title({}, o),
        text: m.outlook_model_transfer_success_text({}, o),
      },
      "disruption-duration": {
        title: m.outlook_model_disruption_duration_title({}, o),
        text: m.outlook_model_disruption_duration_text({}, o),
      },
    },
    family: {
      weather: m.outlook_family_weather({}, o),
      infrastructure: m.outlook_family_infrastructure({}, o),
      external: m.outlook_family_external({}, o),
      operational: m.outlook_family_operational({}, o),
    },
  };
}

export type OutlookCopy = ReturnType<typeof createOutlookCopy>;

export type OutlookPageCopy = StatsPageCopy & { readonly outlook: OutlookCopy };

const cache = new Map<Locale, OutlookPageCopy>();

export function outlookCopyFor(locale: Locale): OutlookPageCopy {
  const cached = cache.get(locale);
  if (cached !== undefined) {
    return cached;
  }
  const created = { ...statsCopyFor(locale), outlook: createOutlookCopy(locale) };
  cache.set(locale, created);
  return created;
}
