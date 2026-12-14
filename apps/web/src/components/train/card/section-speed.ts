import type { SectionFastest } from "@gerlines/schema/section-speed";
import type { SelectionStops } from "../../../motion/protocol.ts";
import { placeStops } from "../../../profile/placement.ts";
import type { ProfileCardSubject } from "../../../profile/subject.ts";

const KMH_PER_MPS = 3.6;
const STEP_KMH = 5;
/** Recorded times are whole minutes: the true run can be up to this much longer than the two of them say. */
const ROUNDING_S = 60;
/** Below this run time the whole minutes say more about rounding than about speed. */
export const SHORTEST_RUN_S = 180;

/** Metres of track between two stops of the drawn route; null while the stops are not placed on it. */
export function sectionMetres(
  subject: ProfileCardSubject,
  selection: SelectionStops | null,
  section: number,
): number | null {
  const metres = selection?.metres;
  if (!(selection && metres) || placeStops(subject.stops, selection) === undefined) return null;
  const from = metres[section];
  const to = metres[section + 1];
  return from === undefined || to === undefined || to <= from ? null : to - from;
}

export type SectionSpeed =
  | { readonly kind: "few" | "short" }
  | { readonly kind: "known"; readonly atLeastKmh: number };

/**
 * The average speed a recorded run time means at least, on the safe side of its whole minutes and rounded down to
 * 5 km/h.
 */
export function sectionSpeed(
  { runSeconds }: Pick<SectionFastest, "runSeconds">,
  metres: number,
): SectionSpeed {
  if (runSeconds === null) return { kind: "few" };
  if (runSeconds < SHORTEST_RUN_S) return { kind: "short" };
  const kmh = (metres / (runSeconds + ROUNDING_S)) * KMH_PER_MPS;
  return { kind: "known", atLeastKmh: Math.floor(kmh / STEP_KMH) * STEP_KMH };
}
