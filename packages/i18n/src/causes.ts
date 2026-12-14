import type { Locale } from "./locale.ts";
import { m } from "./paraglide/messages.js";

/**
 * The words of each cause class (docs/signals.md section 4). Quality notes are no causes and have none here. The
 * neutral class external.emergency has one wording for everything it may stand for (D-086).
 */
const CAUSE_WORDS = {
  construction: m.cause_construction,
  event: m.cause_event,
  "external.animal": m.cause_external_animal,
  "external.authority": m.cause_external_authority,
  "external.emergency": m.cause_external_emergency,
  "external.object": m.cause_external_object,
  "external.ordnance": m.cause_external_ordnance,
  "external.tree": m.cause_external_tree,
  "external.vandalism": m.cause_external_vandalism,
  "facility.station": m.cause_facility_station,
  "infrastructure.bridge": m.cause_infrastructure_bridge,
  "infrastructure.capacity": m.cause_infrastructure_capacity,
  "infrastructure.catenary": m.cause_infrastructure_catenary,
  "infrastructure.closure": m.cause_infrastructure_closure,
  "infrastructure.interlocking": m.cause_infrastructure_interlocking,
  "infrastructure.level_crossing": m.cause_infrastructure_level_crossing,
  "infrastructure.other": m.cause_infrastructure_other,
  "infrastructure.signal": m.cause_infrastructure_signal,
  "infrastructure.speed_restriction": m.cause_infrastructure_speed_restriction,
  "infrastructure.switch": m.cause_infrastructure_switch,
  "infrastructure.track": m.cause_infrastructure_track,
  "operational.abroad": m.cause_operational_abroad,
  "operational.border_control": m.cause_operational_border_control,
  "operational.congestion": m.cause_operational_congestion,
  "operational.connection": m.cause_operational_connection,
  "operational.crew": m.cause_operational_crew,
  "operational.crossing": m.cause_operational_crossing,
  "operational.diversion": m.cause_operational_diversion,
  "operational.dwell": m.cause_operational_dwell,
  "operational.general": m.cause_operational_general,
  "operational.overtaking": m.cause_operational_overtaking,
  "operational.preceding_train": m.cause_operational_preceding_train,
  "operational.previous_trip": m.cause_operational_previous_trip,
  "operational.reduced_speed": m.cause_operational_reduced_speed,
  "operational.rolling_stock": m.cause_operational_rolling_stock,
  strike: m.cause_strike,
  unknown: m.cause_unknown,
  "weather.flood": m.cause_weather_flood,
  "weather.heat": m.cause_weather_heat,
  "weather.landslide": m.cause_weather_landslide,
  "weather.other": m.cause_weather_other,
  "weather.snow_ice": m.cause_weather_snow_ice,
  "weather.storm": m.cause_weather_storm,
} as const;

export type CauseCode = keyof typeof CAUSE_WORDS;

export const CAUSE_CODES = Object.keys(CAUSE_WORDS) as CauseCode[];

/** The cause in words, or null for a class without any (a quality note, or a class newer than this page). */
export function causeLabel(code: string, locale: Locale): string | null {
  return Object.hasOwn(CAUSE_WORDS, code) ? CAUSE_WORDS[code as CauseCode]({}, { locale }) : null;
}
