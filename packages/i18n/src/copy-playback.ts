import type { Locale } from "./locale.ts";
import { m } from "./paraglide/messages.js";

export const PLAYBACK_ERROR_CODES = [
  "not_rendered",
  "not_settled",
  "too_old",
  "epoch_mismatch",
  "offline",
  "unreadable",
] as const;
export type PlaybackErrorCode = (typeof PLAYBACK_ERROR_CODES)[number];

/** The timeline's strings (WP-7.6b), loaded with the lazy panel; the bar's three live in the entry copy. */
export function createPlaybackCopy(locale: Locale) {
  const o = { locale };
  return {
    title: m.playback_title({}, o),
    close: m.playback_close({}, o),
    play: m.playback_play({}, o),
    pause: m.playback_pause({}, o),
    speed: m.playback_speed({}, o),
    time: m.playback_time({}, o),
    loading: m.playback_loading({}, o),
    seeking: m.playback_seeking({}, o),
    empty: m.playback_empty({}, o),
    listError: m.playback_list_error({}, o),
    retry: m.playback_retry({}, o),
    ended: m.playback_ended({}, o),
    stepBack: m.playback_step_back({}, o),
    stepForward: m.playback_step_forward({}, o),
    ruler: m.playback_ruler({}, o),
    rulerHint: m.playback_ruler_hint({}, o),
    dayChoice: m.playback_day_choice({}, o),
    gap: m.playback_gap({}, o),
    ribbon: {
      figures: (values: { time: string; running: string; share: string; measured: string }) =>
        m.ribbon_figures(values, o),
      figuresPlanned: (values: { time: string; running: string }) =>
        m.ribbon_figures_planned(values, o),
      figuresNone: (time: string) => m.ribbon_figures_none({ time }, o),
      later: (time: string) => m.ribbon_later({ time }, o),
      partial: (values: { recorded: string; elapsed: string }) => m.ribbon_partial(values, o),
      warningsMissing: m.ribbon_warnings_missing({}, o),
      loading: m.ribbon_loading({}, o),
      error: m.ribbon_error({}, o),
      marks: m.ribbon_marks({}, o),
      marksGroup: (values: { count: string; from: string; to: string }) =>
        m.ribbon_marks_group(values, o),
      warningBegins: (values: { time: string; event: string; level: string }) =>
        m.ribbon_warning_begins(values, o),
      warningEnds: (values: { time: string; event: string; level: string }) =>
        m.ribbon_warning_ends(values, o),
      rise: (values: {
        from: string;
        to: string;
        before: string;
        after: string;
        lateBefore: string;
        allBefore: string;
        lateAfter: string;
        allAfter: string;
      }) => m.ribbon_rise(values, o),
      calendar: m.ribbon_calendar({}, o),
      calendarDay: (values: { day: string; ready: string; hours: string }) =>
        m.ribbon_calendar_day(values, o),
      calendarPrevious: m.ribbon_calendar_previous({}, o),
      calendarNext: m.ribbon_calendar_next({}, o),
      calendarHint: m.ribbon_calendar_hint({}, o),
      keys: m.ribbon_keys({}, o),
    },
    history: {
      cardListed: (time: string) => m.history_card_listed({ time }, o),
      cardNone: m.history_card_none({}, o),
      sources: m.history_sources({}, o),
      waitingFor: (time: string) => m.history_waiting_for({ time }, o),
    },
    readout: {
      trains: m.history_trains({}, o),
      late: m.history_late({}, o),
      peaks: (values: { count: string; share: string }) => m.history_peaks(values, o),
      timetableOnly: m.history_timetable_only({}, o),
      notRecorded: m.history_not_recorded({}, o),
      notKnown: m.history_not_known({}, o),
      markWarning: m.history_mark_warning({}, o),
      markRise: m.history_mark_rise({}, o),
      about: m.history_about({}, o),
      marksLegend: m.history_marks_legend({}, o),
      counted: m.history_counted({}, o),
      marksAt: (values: { count: string; time: string }) => m.history_marks_at(values, o),
    },
    errors: {
      not_rendered: m.playback_error_not_rendered({}, o),
      not_settled: m.playback_error_not_settled({}, o),
      too_old: m.playback_error_too_old({}, o),
      epoch_mismatch: m.playback_error_epoch_mismatch({}, o),
      offline: m.playback_error_offline({}, o),
      unreadable: m.playback_error_unreadable({}, o),
    } satisfies Record<PlaybackErrorCode, string>,
  };
}

export type PlaybackCopy = ReturnType<typeof createPlaybackCopy>;

const cache = new Map<Locale, PlaybackCopy>();

export function playbackCopyFor(locale: Locale): PlaybackCopy {
  const cached = cache.get(locale);
  if (cached !== undefined) {
    return cached;
  }
  const created = createPlaybackCopy(locale);
  cache.set(locale, created);
  return created;
}
