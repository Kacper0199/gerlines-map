import type { Locale } from "./locale.ts";
import { m } from "./paraglide/messages.js";

export function createAssistantCopy(locale: Locale) {
  const o = { locale };
  return {
    newTitle: m.chat_new_title({}, o),
    new: m.chat_new({}, o),
    introTitle: m.chat_intro_title({}, o),
    introBody: m.chat_intro_body({}, o),
    suggestions: m.chat_suggestions({}, o),
    followups: m.chat_followups({}, o),
    composer: m.chat_composer({}, o),
    placeholder: m.chat_placeholder({}, o),
    recordedNoAnswer: m.chat_recorded_no_answer({}, o),
    recordedLimit: m.chat_recorded_limit({}, o),
    send: m.chat_send({}, o),
    stop: m.chat_stop({}, o),
    tooLong: (over: string) => m.chat_too_long({ over }, o),
    disclaimer: m.chat_disclaimer({}, o),
    answersInEnglish: m.lang_assistant_english({}, o),
    messages: m.chat_messages({}, o),
    you: m.chat_you({}, o),
    assistant: m.chat_assistant({}, o),
    latest: m.chat_latest({}, o),
    working: m.chat_working({}, o),
    ready: m.chat_ready({}, o),
    stepsDone: (seconds: string) => m.chat_steps_done({ seconds }, o),
    stepsDoneUntimed: m.chat_steps_done_untimed({}, o),
    stepFailed: m.chat_step_failed({}, o),
    recordedAt: (time: string) => m.chat_recorded_at({ time }, o),
    recordedLater: (time: string, shown: string) => m.chat_recorded_later({ time, shown }, o),
    recorded: m.chat_recorded({}, o),
    otherDay: (time: string) => m.chat_other_day({ time }, o),
    statementSource: m.chat_statement_source({}, o),
    stopped: m.chat_stopped({}, o),
    copy: m.chat_copy({}, o),
    copied: m.chat_copied({}, o),
    again: m.chat_again({}, o),
    sourcesCount: (count: string) => m.chat_sources_count({ count }, o),
    dataTime: (time: string) => m.chat_data_time({ time }, o),
    value: m.chat_value({}, o),
    valueStep: m.chat_value_step({}, o),
    valueField: m.chat_value_field({}, o),
    valueMissing: m.chat_value_missing({}, o),
    rowsAll: (count: string) => m.chat_rows_all({ count }, o),
    rowsFewer: m.chat_rows_fewer({}, o),
    rowsOf: (shown: string, total: string) => m.chat_rows_of({ shown, total }, o),
    noData: m.chat_no_data({}, o),
    chartHint: m.chat_chart_hint({}, o),
    valueLabel: m.chat_value_label({}, o),
    shown: m.chat_shown({}, o),
    undo: m.chat_undo({}, o),
    undone: m.chat_undone({}, o),
    redo: m.chat_redo({}, o),
    details: m.chat_details({}, o),
    actionMissing: m.chat_action_missing({}, o),
    actionTime: m.chat_action_time({}, o),
    actionError: m.chat_action_error({}, o),
    history: m.chat_history({}, o),
    historyBack: m.chat_history_back({}, o),
    historyNote: m.chat_history_note({}, o),
    historyEmpty: m.chat_history_empty({}, o),
    historyDelete: (title: string) => m.chat_history_delete({ title }, o),
    historyClear: m.chat_history_clear({}, o),
    historyClearSure: m.chat_history_clear_sure({}, o),
    retry: m.chat_retry({}, o),
    retryIn: (seconds: string) => m.chat_retry_in({ seconds }, o),
    connecting: m.chat_connecting({}, o),
    unreachableTitle: m.chat_unreachable_title({}, o),
    unreachableBody: m.chat_unreachable_body({}, o),
    offDisabled: m.chat_off_disabled({}, o),
    offBudget: m.chat_off_budget({}, o),
    errorInvalid: m.chat_error_invalid({}, o),
    errorTooLong: m.chat_error_too_long({}, o),
    errorRate: m.chat_error_rate({}, o),
    errorSession: m.chat_error_session({}, o),
    errorBusy: m.chat_error_busy({}, o),
    errorAccess: m.chat_error_access({}, o),
    errorInternal: m.chat_error_internal({}, o),
    errorNetwork: m.chat_error_network({}, o),
    errorTimeout: m.outage_chat_timeout({}, o),
    privacyHistory: m.chat_privacy_history({}, o),
    privacyBody: m.chat_privacy_body({}, o),
    aboutAnswers: m.assistant_objects_about({}, o),
    objects: {
      back: m.assistant_objects_back({}, o),
      explore: m.assistant_objects_explore({}, o),
      returnTo: m.assistant_objects_return({}, o),
      sources: m.assistant_objects_sources({}, o),
      inAnswer: m.assistant_objects_in_answer({}, o),
      kinds: {
        train: m.assistant_objects_kind_train({}, o),
        station: m.assistant_objects_kind_station({}, o),
        line: m.assistant_objects_kind_line({}, o),
        stat: m.assistant_objects_kind_stat({}, o),
      },
      missing: m.assistant_objects_missing({}, o),
      sourcesCount: (count: string) => m.assistant_objects_sources_count({ count }, o),
      licenceUnknown: m.assistant_objects_licence_unknown({}, o),
    },
  };
}

export type AssistantCopy = ReturnType<typeof createAssistantCopy>;

const cache = new Map<Locale, AssistantCopy>();

export function assistantCopyFor(locale: Locale): AssistantCopy {
  let copy = cache.get(locale);
  if (copy === undefined) {
    copy = createAssistantCopy(locale);
    cache.set(locale, copy);
  }
  return copy;
}
