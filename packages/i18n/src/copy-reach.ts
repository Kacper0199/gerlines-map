import type { Locale } from "./locale.ts";
import { m } from "./paraglide/messages.js";

export function createReachCopy(locale: Locale) {
  const o = { locale };
  return {
    open: m.reach_open({}, o),
    close: m.reach_close({}, o),
    count: (count: number) => m.reach_count({ count }, o),
    within: (duration: string) => m.reach_within({ duration }, o),
    slider: m.reach_slider({}, o),
    hours: (hours: number) => m.reach_hours({ hours: String(hours) }, o),
    farthest: m.reach_farthest({}, o),
    km: (km: string) => m.reach_km({ km }, o),
    leaving: (time: string) => m.reach_leaving({ time }, o),
    changeTime: m.reach_change_time({}, o),
    hint: m.reach_hint({}, o),
    about: m.reach_about({}, o),
    limited: (duration: string) => m.reach_limited({ duration }, o),
    none: m.reach_none({}, o),
    loading: m.reach_loading({}, o),
    failed: m.reach_failed({}, o),
    journeyFailed: m.reach_journey_failed({}, o),
  };
}

export type ReachCopy = ReturnType<typeof createReachCopy>;

const cache = new Map<Locale, ReachCopy>();

export function reachCopyFor(locale: Locale): ReachCopy {
  let copy = cache.get(locale);
  if (copy === undefined) {
    copy = createReachCopy(locale);
    cache.set(locale, copy);
  }
  return copy;
}
