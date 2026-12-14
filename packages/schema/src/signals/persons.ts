/**
 * The source values of rule 1 of docs/signals.md, in one place: which IRIS codes and HIM categories stand for a cause
 * that involves persons (served and stored only as the neutral class), and which HIM categories are known to involve
 * none. The cause map of the notice parser is built from these lists and the API's serialiser judges every row by
 * them a second time, so the two cannot drift; a test holds the seeded `cause_map` of the database equal to the map.
 * A change here is a change of the cause map: it needs a new map version in a migration and every day held parsed
 * again.
 */

/** The single cause code every cause that involves persons is reduced to. */
export const NEUTRAL_CAUSE_CODE = "external.emergency";

/**
 * IRIS message codes in the neutral class: persons at the track or in the train, medical care, the emergency brake,
 * operations of police, fire brigade and rescue services, an accident at a level crossing (19), the withdrawn 23, and
 * from map version 2 on passport and customs checks (13) and official measures (67).
 */
export const NEUTRAL_IRIS_CODES = [2, 3, 5, 6, 7, 8, 13, 19, 23, 67] as const;

/** The cause map holds every IRIS code from 0 up to this one; a code above it is one the map does not know. */
export const MAPPED_IRIS_CODE_MAX = 99;

/** IRIS HIM categories in the neutral class. */
export const NEUTRAL_HIM_CATEGORIES = ["MEDIZINISCHER_NOTFALL", "POLIZEIEINSATZ"] as const;

/**
 * IRIS HIM categories known to involve no person. Every other category, also one nobody has seen yet, is held to the
 * neutral class (deny by default).
 */
export const HARMLESS_HIM_CATEGORIES = [
  "BAUARBEITEN",
  "TECHNISCHES_PROBLEM_FAHRZEUG",
  "TECHNISCHES_PROBLEM_STRECKE",
  "URSACHE_UNSPEZIFIZIERT",
] as const;

/** Notice kinds whose code names a cause: a code the map does not hold makes such a notice neutral. */
export const CAUSE_NAMING_KINDS = ["delay_cause", "quality"] as const;

export type NeutralIrisCode = (typeof NEUTRAL_IRIS_CODES)[number];
export type NeutralHimCategory = (typeof NEUTRAL_HIM_CATEGORIES)[number];
export type HarmlessHimCategory = (typeof HARMLESS_HIM_CATEGORIES)[number];

/** The id of a message that was neutral at a stop in any version is stored as a keyed hash (HMAC-SHA-256, 64 hex). */
export const KEYED_HASH = /^[0-9a-f]{64}$/;

const NEUTRAL_CODES: ReadonlySet<number> = new Set(NEUTRAL_IRIS_CODES);
const HARMLESS_CATEGORIES: ReadonlySet<string> = new Set(HARMLESS_HIM_CATEGORIES);
const NAMING_KINDS: ReadonlySet<string> = new Set(CAUSE_NAMING_KINDS);

export const isNeutralIrisCode = (code: number): boolean => NEUTRAL_CODES.has(code);

export const isMappedIrisCode = (code: number): boolean =>
  Number.isInteger(code) && code >= 0 && code <= MAPPED_IRIS_CODE_MAX;

export const isHarmlessHimCategory = (category: string): boolean =>
  HARMLESS_CATEGORIES.has(category);

/**
 * Whether a notice's own source values hold it to the neutral class, judged as the notice views of the database judge
 * a stored row: a HIM category outside those known to involve no person, a neutral code whatever the kind, or a code
 * the map does not hold on a kind whose code names a cause.
 */
export function noticeSourceInvolvesPersons(notice: {
  readonly kind: string | null;
  readonly code: number | null;
  readonly category: string | null;
}): boolean {
  if (notice.category !== null && !isHarmlessHimCategory(notice.category)) return true;
  if (notice.code === null) return false;
  if (isNeutralIrisCode(notice.code)) return true;
  return notice.kind !== null && NAMING_KINDS.has(notice.kind) && !isMappedIrisCode(notice.code);
}
