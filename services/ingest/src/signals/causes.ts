/**
 * The one cause taxonomy of the signal plane (docs/signals.md sections 4 and 5) and the maps from source
 * vocabularies to it. A cause that is an event involving a person at the track or in the train (persons on the
 * track, a passenger's medical care, the emergency brake, an accident at a level crossing) or an operation of police,
 * fire brigade or rescue services maps to the single neutral code `external.emergency` (binding rule 1): no other
 * code can say which of them it was, and a notice with it keeps nothing from the source. Operational causes about
 * staff (shortage, illness, late crews: codes 4, 30, 49, 50, 51) are not events at the track or train and stay
 * `operational.crew`.
 * Which source values are neutral is not written here: the lists of `@gerlines/schema/signals/persons` are, and the
 * API's serialiser judges by the same lists.
 * Migrations 0100, 0105 and 0106 seed the same rows; an integration test holds the two equal.
 */
import {
  type HarmlessHimCategory,
  NEUTRAL_CAUSE_CODE,
  NEUTRAL_HIM_CATEGORIES,
  NEUTRAL_IRIS_CODES,
} from "@gerlines/schema/signals/persons";

export type CauseFamily =
  | "construction"
  | "infrastructure"
  | "external"
  | "weather"
  | "operational"
  | "strike"
  | "event"
  | "facility"
  | "quality"
  | "unknown";

export interface CauseCode {
  readonly code: string;
  readonly family: CauseFamily;
  /** A cause that can open an incident; secondary ones (knock-on, quality) only label a train. */
  readonly isPrimary: boolean;
  readonly neutral: boolean;
}

export const NEUTRAL_CAUSE = NEUTRAL_CAUSE_CODE;

const neutralEntries = (values: readonly (string | number)[]): Record<string, string> =>
  Object.fromEntries(values.map((value) => [String(value), NEUTRAL_CAUSE]));

const primary = (code: string, family: CauseFamily): CauseCode => ({
  code,
  family,
  isPrimary: true,
  neutral: false,
});
const secondary = (code: string, family: CauseFamily): CauseCode => ({
  code,
  family,
  isPrimary: false,
  neutral: false,
});

export const CAUSE_CODES: readonly CauseCode[] = [
  primary("construction", "construction"),
  primary("infrastructure.signal", "infrastructure"),
  primary("infrastructure.switch", "infrastructure"),
  primary("infrastructure.interlocking", "infrastructure"),
  primary("infrastructure.catenary", "infrastructure"),
  primary("infrastructure.track", "infrastructure"),
  primary("infrastructure.bridge", "infrastructure"),
  primary("infrastructure.level_crossing", "infrastructure"),
  primary("infrastructure.speed_restriction", "infrastructure"),
  primary("infrastructure.capacity", "infrastructure"),
  primary("infrastructure.closure", "infrastructure"),
  primary("infrastructure.other", "infrastructure"),
  { code: NEUTRAL_CAUSE, family: "external", isPrimary: true, neutral: true },
  primary("external.animal", "external"),
  primary("external.tree", "external"),
  primary("external.object", "external"),
  primary("external.vandalism", "external"),
  primary("external.ordnance", "external"),
  primary("external.authority", "external"),
  primary("weather.storm", "weather"),
  primary("weather.snow_ice", "weather"),
  primary("weather.flood", "weather"),
  primary("weather.landslide", "weather"),
  primary("weather.heat", "weather"),
  primary("weather.other", "weather"),
  secondary("operational.preceding_train", "operational"),
  secondary("operational.previous_trip", "operational"),
  secondary("operational.crew", "operational"),
  secondary("operational.rolling_stock", "operational"),
  secondary("operational.connection", "operational"),
  secondary("operational.crossing", "operational"),
  secondary("operational.overtaking", "operational"),
  secondary("operational.dwell", "operational"),
  secondary("operational.diversion", "operational"),
  secondary("operational.reduced_speed", "operational"),
  secondary("operational.border_control", "operational"),
  secondary("operational.abroad", "operational"),
  secondary("operational.congestion", "operational"),
  secondary("operational.general", "operational"),
  primary("strike", "strike"),
  primary("event", "event"),
  primary("facility.station", "facility"),
  secondary("quality.wifi", "quality"),
  secondary("quality.entertainment", "quality"),
  secondary("quality.coach_order", "quality"),
  secondary("quality.missing_coach", "quality"),
  secondary("quality.accessibility", "quality"),
  secondary("quality.reservation", "quality"),
  secondary("quality.catering", "quality"),
  secondary("quality.bike", "quality"),
  secondary("quality.crowding", "quality"),
  secondary("quality.vehicle_swap", "quality"),
  secondary("quality.restored", "quality"),
  secondary("quality.other", "quality"),
  secondary("unknown", "unknown"),
];

/** The label key of a cause code; the texts are the interface's, in its message catalogues. */
export const labelKeyOf = (code: string): string => `cause.${code}`;

/** A source vocabulary the map reads: IRIS message codes, IRIS HIM categories, the GTFS-RT cause enum. */
export type CauseScheme = "iris_code" | "iris_him_category" | "gtfs_rt_cause";

/**
 * One row per source value: a cause code, or null where the value is known and names no cause (no reason
 * given, a replacement bus is an effect). The meanings of the IRIS codes are those of the DB Timetables
 * interface description, cross-checked against Travel::Status::DE::IRIS 2.05 (`Result.pm`, codes as of
 * 2025-12-14). Code 23 changed meaning (fire brigade in the older table, operational stabilisation in the newer)
 * and was withdrawn on 2025-12-14; where one reading involves persons the neutral class wins, which costs nothing
 * now. Code 19 (accident at a level crossing) is neutral because it involves persons. Codes 13 (passport and customs check) and 67 (official measure,
 * the phrase DB uses where unauthorised persons on the line are the stated reason) are operations of the police:
 * every recorded gtfs.de alert with their texts carried the cause POLICE_ACTIVITY, so both are neutral from map
 * version 2 on (D-103). The neutral codes are the list of the schema package; this table holds every other code.
 */
const HARMLESS_IRIS_CODE_MAP: Readonly<Record<number, string | null>> = {
  0: null,
  1: "unknown",
  4: "operational.crew",
  9: "strike",
  10: "external.animal",
  11: "weather.storm",
  12: "operational.connection",
  14: "facility.station",
  15: "external.vandalism",
  16: "external.ordnance",
  17: "infrastructure.bridge",
  18: "external.tree",
  20: "external.animal",
  21: "operational.connection",
  22: "weather.other",
  24: "operational.abroad",
  25: "operational.rolling_stock",
  26: "operational.rolling_stock",
  27: "operational.rolling_stock",
  28: "external.object",
  29: null,
  30: "operational.crew",
  31: "construction",
  32: "operational.dwell",
  33: "infrastructure.catenary",
  34: "infrastructure.signal",
  35: "infrastructure.closure",
  36: "operational.rolling_stock",
  37: "operational.rolling_stock",
  38: "infrastructure.track",
  39: "operational.congestion",
  40: "infrastructure.interlocking",
  41: "infrastructure.level_crossing",
  42: "infrastructure.speed_restriction",
  43: "operational.preceding_train",
  44: "operational.crossing",
  45: "operational.overtaking",
  46: "operational.overtaking",
  47: "operational.rolling_stock",
  48: "operational.previous_trip",
  49: "operational.crew",
  50: "operational.crew",
  51: "operational.crew",
  52: "strike",
  53: "weather.storm",
  54: "infrastructure.capacity",
  55: "operational.preceding_train",
  56: "operational.rolling_stock",
  57: "operational.dwell",
  58: "operational.diversion",
  59: "weather.snow_ice",
  60: "weather.other",
  61: "operational.rolling_stock",
  62: "operational.rolling_stock",
  63: "operational.rolling_stock",
  64: "infrastructure.switch",
  65: "weather.landslide",
  66: "weather.flood",
  68: "operational.dwell",
  69: "operational.reduced_speed",
  70: "quality.wifi",
  71: "quality.wifi",
  72: "quality.entertainment",
  73: "quality.coach_order",
  74: "quality.coach_order",
  75: "quality.coach_order",
  76: "quality.coach_order",
  77: "quality.missing_coach",
  78: null,
  79: "quality.missing_coach",
  80: "quality.coach_order",
  81: "quality.vehicle_swap",
  82: "quality.missing_coach",
  83: "quality.accessibility",
  84: "quality.restored",
  85: "quality.missing_coach",
  86: "quality.reservation",
  87: "quality.reservation",
  88: "quality.restored",
  89: "quality.restored",
  90: "quality.catering",
  91: "quality.bike",
  92: "quality.bike",
  93: "quality.accessibility",
  94: "quality.catering",
  95: "quality.accessibility",
  96: "quality.crowding",
  97: "quality.crowding",
  98: "quality.other",
  99: "operational.general",
};

export const IRIS_CODE_MAP: Readonly<Record<number, string | null>> = {
  ...HARMLESS_IRIS_CODE_MAP,
  ...neutralEntries(NEUTRAL_IRIS_CODES),
};

/**
 * The HIM categories the recordings of 2026-11-11 and 2026-11-12 hold. A category missing here is a cause this map
 * does not know to involve no person, so the parser stores it in the neutral class (deny by default) and
 * counts it as unmapped. MEDIZINISCHER_NOTFALL (a passenger's medical emergency, first seen 2026-11-12) is neutral.
 * The categories known to involve no person, and the neutral ones, are the lists of the schema package: this table
 * gives each harmless category its cause and cannot name another.
 */
const HARMLESS_HIM_CATEGORY_MAP: Readonly<Record<HarmlessHimCategory, string>> = {
  BAUARBEITEN: "construction",
  TECHNISCHES_PROBLEM_FAHRZEUG: "operational.rolling_stock",
  TECHNISCHES_PROBLEM_STRECKE: "infrastructure.other",
  URSACHE_UNSPEZIFIZIERT: "unknown",
};

export const IRIS_HIM_CATEGORY_MAP: Readonly<Record<string, string | null>> = {
  ...HARMLESS_HIM_CATEGORY_MAP,
  ...neutralEntries(NEUTRAL_HIM_CATEGORIES),
};

/**
 * The cause enum of GTFS-RT alerts (gtfs.de, DELFI), already stored in `alert_message.cause`. The enum alone does not
 * tell persons apart (gtfs.de sends "Unbefugte Personen auf der Strecke" as OTHER_CAUSE and "Personen im Gleis" as
 * UNKNOWN_CAUSE), so a gtfs.de alert is classified by `classifyAlert` in `alert-causes.ts`, which reads its cause
 * text through the IRIS code map and takes the stricter of text and enum. `alert_message` still keeps every text as
 * given: a reader that shows alert texts goes through `classifyAlert`.
 */
export const GTFS_RT_CAUSE_MAP: Readonly<Record<string, string | null>> = {
  UNKNOWN_CAUSE: "unknown",
  OTHER_CAUSE: "unknown",
  TECHNICAL_PROBLEM: "infrastructure.other",
  STRIKE: "strike",
  DEMONSTRATION: "event",
  ACCIDENT: NEUTRAL_CAUSE,
  HOLIDAY: "event",
  WEATHER: "weather.other",
  MAINTENANCE: "construction",
  CONSTRUCTION: "construction",
  POLICE_ACTIVITY: NEUTRAL_CAUSE,
  MEDICAL_EMERGENCY: NEUTRAL_CAUSE,
};

/**
 * The `cause` of a DB OpenBoards disruption (`MessageDisruptionCommunicationMultiLanguage`, OpenBoards 1.0.2). It is
 * read only for boards built in memory and is not seeded into the database, so it stays out of the versioned maps
 * below. Accident, police and medical causes are neutral; UNKNOWN_CAUSE and OTHER_CAUSE are neutral too, because the
 * enum alone cannot tell persons apart (gtfs.de sends persons texts with the same two values, D-101), and so is a
 * value this map does not know or a disruption without a cause (deny by default).
 */
export const OPENBOARDS_DISRUPTION_CAUSE_MAP: Readonly<Record<string, string>> = {
  UNKNOWN_CAUSE: NEUTRAL_CAUSE,
  OTHER_CAUSE: NEUTRAL_CAUSE,
  TECHNICAL_PROBLEM_RAILWAY_SECTION: "infrastructure.other",
  TECHNICAL_PROBLEM_VEHICLE: "operational.rolling_stock",
  TECHNICAL_PROBLEM_OTHER: "infrastructure.other",
  STRIKE: "strike",
  DEMONSTRATION: "event",
  ACCIDENT: NEUTRAL_CAUSE,
  HOLIDAY: "event",
  WEATHER_STORM: "weather.storm",
  WEATHER_HEAT: "weather.heat",
  WEATHER_WINTER: "weather.snow_ice",
  MAINTENANCE: "construction",
  CONSTRUCTION: "construction",
  POLICE_ACTIVITY: NEUTRAL_CAUSE,
  MEDICAL_EMERGENCY: NEUTRAL_CAUSE,
};

/** The cause code of an OpenBoards disruption cause; neutral for a missing or unknown value. */
export function openBoardsDisruptionCause(value: string | undefined): string {
  return value !== undefined && Object.hasOwn(OPENBOARDS_DISRUPTION_CAUSE_MAP, value)
    ? (OPENBOARDS_DISRUPTION_CAUSE_MAP[value] ?? NEUTRAL_CAUSE)
    : NEUTRAL_CAUSE;
}

/**
 * The cause code of an OpenBoards RIS cause code or quality deviation, which use the IRIS code numbers (`2` or `02`).
 * `null` for a code the IRIS map knows to name no cause; neutral for a code it does not know (deny by default).
 */
export function openBoardsRisCause(code: string): string | null {
  if (!/^\d{1,3}$/.test(code)) return NEUTRAL_CAUSE;
  const found = lookupCause("iris_code", Number(code));
  return found.mapped ? found.causeCode : NEUTRAL_CAUSE;
}

export interface CauseMapRow {
  readonly scheme: CauseScheme;
  readonly sourceValue: string;
  readonly mapVersion: number;
  readonly causeCode: string | null;
}

/**
 * Map rows a later version replaced. A changed mapping is a new version, never an edited row: the database keeps
 * every version, and every reader takes the highest version of a source value (`cause_map_current`, 0106). The
 * maps above are the current versions; a value listed here has its current row one version above its newest
 * replaced one.
 */
export const REPLACED_CAUSE_MAP_ROWS: readonly CauseMapRow[] = [
  {
    scheme: "iris_code",
    sourceValue: "13",
    mapVersion: 1,
    causeCode: "operational.border_control",
  },
  { scheme: "iris_code", sourceValue: "67", mapVersion: 1, causeCode: "external.authority" },
];

const MAPS: Readonly<Record<CauseScheme, Readonly<Record<string, string | null>>>> = {
  iris_code: IRIS_CODE_MAP,
  iris_him_category: IRIS_HIM_CATEGORY_MAP,
  gtfs_rt_cause: GTFS_RT_CAUSE_MAP,
};

const SCHEMES: readonly CauseScheme[] = ["iris_code", "iris_him_category", "gtfs_rt_cause"];

const byValueAndVersion = (a: CauseMapRow, b: CauseMapRow): number =>
  a.scheme.localeCompare(b.scheme) ||
  a.sourceValue.localeCompare(b.sourceValue, "en", { numeric: true }) ||
  a.mapVersion - b.mapVersion;

function currentVersion(scheme: CauseScheme, sourceValue: string): number {
  return REPLACED_CAUSE_MAP_ROWS.reduce(
    (version, row) =>
      row.scheme === scheme && row.sourceValue === sourceValue
        ? Math.max(version, row.mapVersion + 1)
        : version,
    1,
  );
}

/** The current map: one row per source value, at its highest version, in a stable order. */
export function currentCauseMapRows(): CauseMapRow[] {
  return SCHEMES.flatMap((scheme) =>
    Object.entries(MAPS[scheme]).map(([sourceValue, causeCode]) => ({
      scheme,
      sourceValue,
      mapVersion: currentVersion(scheme, sourceValue),
      causeCode,
    })),
  ).sort(byValueAndVersion);
}

/** Every map row the database holds, every version, in a stable order, as migrations 0100, 0105 and 0106 seed them. */
export function causeMapRows(): CauseMapRow[] {
  return [...currentCauseMapRows(), ...REPLACED_CAUSE_MAP_ROWS].sort(byValueAndVersion);
}

/** What a source value means: mapped to a cause (or to none on purpose), or not in the map at all. */
export type CauseLookup =
  | { readonly mapped: true; readonly causeCode: string | null }
  | { readonly mapped: false };

export function lookupCause(scheme: CauseScheme, value: string | number): CauseLookup {
  const map = MAPS[scheme];
  const key = String(value);
  return Object.hasOwn(map, key)
    ? { mapped: true, causeCode: map[key] ?? null }
    : { mapped: false };
}

const BY_CODE = new Map(CAUSE_CODES.map((cause) => [cause.code, cause]));

export function causeCode(code: string): CauseCode | undefined {
  return BY_CODE.get(code);
}

export const isNeutral = (code: string | null): boolean =>
  code !== null && BY_CODE.get(code)?.neutral === true;

/** The source values of IRIS notices by what the current map makes of them, for SQL that must judge as the parser. */
export interface NoticeVersionValues {
  /** IRIS codes mapped to the neutral class. */
  readonly neutralCodes: readonly number[];
  /** IRIS codes mapped to a cause that involves no person, or on purpose to none. */
  readonly harmlessCodes: readonly number[];
  /** HIM categories mapped to a cause that involves no person, or on purpose to none. */
  readonly harmlessCategories: readonly string[];
}

export function neutralVersionValues(): NoticeVersionValues {
  const codes = Object.entries(IRIS_CODE_MAP).map(
    ([code, cause]) => [Number(code), cause] as const,
  );
  return {
    neutralCodes: codes.filter(([, cause]) => isNeutral(cause)).map(([code]) => code),
    harmlessCodes: codes.filter(([, cause]) => !isNeutral(cause)).map(([code]) => code),
    harmlessCategories: Object.entries(IRIS_HIM_CATEGORY_MAP)
      .filter(([, cause]) => !isNeutral(cause))
      .map(([category]) => category),
  };
}
