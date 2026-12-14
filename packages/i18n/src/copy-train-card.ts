import type { Locale } from "./locale.ts";
import { m } from "./paraglide/messages.js";

/** The strings of the train card's second version, loaded with the lazy card and not with the entry. */
export function createTrainCardCopy(locale: Locale) {
  const o = { locale };
  return {
    delayAt: (stop: string) => m.tcard_delay_at({ stop }, o),
    earlierStops: (count: number, origin: string) => m.tcard_earlier_stops({ count, origin }, o),
    moreStops: (count: number) => m.tcard_more_stops({ count }, o),
    sections: m.tcard_sections({}, o),
    forecast: m.tcard_forecast({}, o),
    speed: m.tcard_speed({}, o),
    profile: m.tcard_profile({}, o),
    forecastAbout: (delay: string) => m.tcard_forecast_about({ delay }, o),
    profileOnMap: m.tcard_profile_on_map({}, o),
    stripTitle: m.tcard_strip_title({}, o),
    stripWorst: (from: string, to: string, minutes: string) =>
      m.tcard_strip_worst({ from, to, minutes }, o),
    stripBest: (from: string, to: string, minutes: string) =>
      m.tcard_strip_best({ from, to, minutes }, o),
    stripEven: m.tcard_strip_even({}, o),
    forecastFor: (stop: string) => m.tcard_fc_for({ stop }, o),
    forecastFeed: m.tcard_fc_feed({}, o),
    forecastTypical: m.tcard_fc_typical({}, o),
    forecastBound: m.tcard_fc_bound({}, o),
    forecastNoRange: m.tcard_fc_no_range({}, o),
    forecastNoRangeShort: m.tcard_fc_no_range_short({}, o),
    forecastChance: (minutes: number) => m.tcard_fc_chance({ minutes }, o),
    forecastCollecting: m.tcard_fc_collecting({}, o),
    forecastNotShown: m.tcard_fc_not_shown({}, o),
    forecastChecked: m.tcard_fc_checked({}, o),
    forecastChancesState: (from: string, to: string) => m.tcard_fc_chances_state({ from, to }, o),
    forecastFurther: m.tcard_fc_further({}, o),
    depthAbout: (title: string) => m.tcard_depth_about({ title }, o),
    depthChances: m.tcard_depth_chances({}, o),
    depthTooFew: (runs: string, min: string) => m.tcard_depth_too_few({ runs, min }, o),
    depthAllShares: m.tcard_depth_all_shares({}, o),
    depthAllMinutes: m.tcard_depth_all_minutes({}, o),
    depthMapInfo: m.tcard_depth_map_info({}, o),
    stageLabel: (series: string) => m.tcard_stage_label({ series }, o),
    stageTurn: m.tcard_stage_turn({}, o),
    stageDegrees: (degrees: number) => m.tcard_stage_degrees({ degrees }, o),
    stagePause: m.tcard_stage_pause({}, o),
    stagePlay: m.tcard_stage_play({}, o),
    stageNote: m.tcard_stage_note({}, o),
    stageCars: (shown: number, cars: number) => m.tcard_stage_cars({ shown, cars }, o),
    stageTypicalName: m.tcard_stage_typical_name({}, o),
    stageTypicalSeries: m.tcard_stage_typical_series({}, o),
    stageTypicalKind: m.tcard_stage_typical_kind({}, o),
    stageTypicalUnmodelled: m.tcard_stage_typical_unmodelled({}, o),
    notices: m.tcard_notices({}, o),
    noticesNoneShort: m.tcard_notices_none_short({}, o),
    noticesNone: m.tcard_notices_none({}, o),
    noticesGap: m.tcard_notices_gap({}, o),
    noticesKnown: (time: string) => m.tcard_notices_known({ time }, o),
    noticesSpan: (from: string, to: string) => m.tcard_notices_span({ from, to }, o),
    speedNow: m.tcard_speed_now({}, o),
    speedFastest: m.tcard_speed_fastest({}, o),
    speedAtLeast: (speed: string) => m.tcard_speed_atleast({ speed }, o),
    speedObserved: (section: {
      from: string;
      to: string;
      times: number;
      runs: number;
      days: number;
    }) => m.tcard_speed_observed(section, o),
    speedFew: m.tcard_speed_few({}, o),
    speedShort: m.tcard_speed_short({}, o),
  };
}

export type TrainCardCopy = ReturnType<typeof createTrainCardCopy>;

const cache = new Map<Locale, TrainCardCopy>();

export function trainCardCopyFor(locale: Locale): TrainCardCopy {
  const cached = cache.get(locale);
  if (cached !== undefined) {
    return cached;
  }
  const created = createTrainCardCopy(locale);
  cache.set(locale, created);
  return created;
}
