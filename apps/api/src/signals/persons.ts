import {
  HARMLESS_HIM_CATEGORIES,
  KEYED_HASH,
  NEUTRAL_CAUSE_CODE,
  noticeSourceInvolvesPersons,
} from "@gerlines/schema/signals/persons";

/**
 * The IRIS HIM categories known to involve no person: the list of the schema package, which the cause map of the
 * notice parser is built from. Any other category, the police category and every category the map does not hold
 * included, is served as the neutral class: rule 1, deny by default.
 */
export const SHOWN_HIM_CATEGORIES: ReadonlySet<string> = new Set(HARMLESS_HIM_CATEGORIES);

/**
 * Whether a notice row falls under rule 1 by any sign: the flag (the query decides it per message), the neutral
 * cause, the kind, a keyed hash as its id, or its own source values judged a second time here by the lists the
 * parser's cause map is built from (a neutral IRIS code, a HIM category outside those known to involve no person, a
 * delay or quality code the map does not hold). The query and the notice views judge the same by the cause map of the
 * database; this layer holds when a query or a view does not.
 */
export function involvesPersons(row: {
  readonly neutral: boolean | null;
  readonly cause_code: string | null;
  readonly kind: string | null;
  readonly code: number | null;
  readonly category: string | null;
  readonly notice_key: string | null;
}): boolean {
  return (
    row.neutral === true ||
    row.cause_code === NEUTRAL_CAUSE_CODE ||
    row.kind === "neutral" ||
    (row.notice_key !== null && KEYED_HASH.test(row.notice_key)) ||
    noticeSourceInvolvesPersons(row)
  );
}
