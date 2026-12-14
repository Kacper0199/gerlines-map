import type { Locale } from "./locale.ts";
import { m } from "./paraglide/messages.js";

export function createBoardCopy(locale: Locale) {
  const o = { locale };
  return {
    views: m.board_views({}, o),
    departures: m.board_departures({}, o),
    arrivals: m.board_arrivals({}, o),
    about: m.board_about({}, o),
    window: (from: string, to: string, day: string) => m.board_window({ from, to, day }, o),
    nextHour: m.board_next_hour({}, o),
    late: m.board_late({}, o),
    lateUnknown: m.board_late_unknown({}, o),
    cancelledCount: m.board_cancelled_count({}, o),
    colTime: m.board_col_time({}, o),
    colTo: m.board_col_to({}, o),
    colFrom: m.board_col_from({}, o),
    colPlatform: m.board_col_platform({}, o),
    colStatus: m.board_col_status({}, o),
    planned: m.board_planned({}, o),
    expected: m.board_expected({}, o),
    failedTitle: m.board_failed_title({}, o),
    onTime: m.board_on_time({}, o),
    cancelled: m.board_cancelled({}, o),
    minutesLate: (minutes: string) => m.board_minutes_late({ minutes }, o),
    minutesEarly: (minutes: string) => m.board_minutes_early({ minutes }, o),
    planShort: m.board_plan_short({}, o),
    planOnly: m.board_plan_only({}, o),
    extra: m.board_extra({}, o),
    via: (stops: string) => m.board_via({ stops }, o),
    insteadTo: (station: string) => m.board_instead_to({ station }, o),
    insteadFrom: (station: string) => m.board_instead_from({ station }, o),
    noEnd: m.board_no_end({}, o),
    earlier: m.board_earlier({}, o),
    later: m.board_later({}, o),
    backToNow: m.board_back_to_now({}, o),
    now: (time: string) => m.board_now({ time }, o),
    spanEnd: m.board_span_end({}, o),
    loading: m.board_loading({}, o),
    empty: (time: string) => m.board_empty({ time }, o),
    emptyFilter: (time: string) => m.board_empty_filter({ time }, o),
    filter: m.board_filter({}, o),
    filterClear: m.board_filter_clear({}, o),
    groupLong: m.board_group_long({}, o),
    groupRegional: m.board_group_regional({}, o),
    groupSbahn: m.board_group_sbahn({}, o),
    groupOther: m.board_group_other({}, o),
    trackAll: m.board_track_all({}, o),
    track: (track: string) => m.board_track({ track }, o),
    failed: m.board_failed({}, o),
    retry: m.board_retry({}, o),
    timeUnknown: m.clock_unknown({}, o),
    failedDay: m.board_failed_day({}, o),
    failedConfig: m.board_failed_config({}, o),
    failedStation: m.board_failed_station({}, o),
    updateFailed: m.board_update_failed({}, o),
    liveFrom: (time: string) => m.board_live_from({ time }, o),
    staleFrom: (time: string) => m.board_stale_from({ time }, o),
    noLive: m.board_no_live({}, o),
    sources: m.board_sources({}, o),
    unnamed: (count: number) => m.board_unnamed({ count }, o),
    ribbon: (from: string, to: string, trains: string, late: string, cancelled: string) =>
      m.board_ribbon({ from, to, trains, late, cancelled }, o),
    warningsHere: (count: number) => m.board_warnings_here({ count }, o),
    hallOpen: m.board_hall_open({}, o),
    hallClose: m.board_hall_close({}, o),
    hallFullscreen: m.board_hall_fullscreen({}, o),
    hallNotDb: m.board_hall_not_db({}, o),
    notesMore: (count: number, notes: string) =>
      m.board_notes_more({ count: String(count), notes }, o),
  };
}

export type BoardCopy = ReturnType<typeof createBoardCopy>;

const cache = new Map<Locale, BoardCopy>();

export function boardCopyFor(locale: Locale): BoardCopy {
  let copy = cache.get(locale);
  if (copy === undefined) {
    copy = createBoardCopy(locale);
    cache.set(locale, copy);
  }
  return copy;
}
