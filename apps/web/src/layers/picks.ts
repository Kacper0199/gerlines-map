import type { MapWarning, MapWork } from "@gerlines/schema/map-data";
import type { WarningPick } from "./WarningCard.tsx";
import type { WorksPick } from "./WorksCard.tsx";

/**
 * A pressed place on the map, as the geographic point under the pointer, and the ids of what lay under it: the card
 * reads them from the answer of the moment and stays at the point while the map moves.
 */
export interface GroundPick {
  readonly ids: readonly string[];
  readonly lng: number;
  readonly lat: number;
}

/**
 * The warnings of a pressed place as the current answer has them. A warning that ended or changed since the press
 * shows as it is now, and a place none of whose warnings are left has no card.
 */
export function warningPickOf(
  pick: GroundPick | null,
  answer: { readonly warnings: readonly MapWarning[] } | null,
): WarningPick | null {
  if (!pick || !answer) return null;
  const warnings = answer.warnings.filter((warning) => pick.ids.includes(warning.id));
  return warnings.length > 0 ? { warnings, lng: pick.lng, lat: pick.lat } : null;
}

/** The works and disruptions of a pressed place from the current answer: disruptions and severe ones first, at most `limit`. */
export function worksPickOf(
  pick: GroundPick | null,
  answer: { readonly notices: readonly MapWork[] } | null,
  limit: number,
): WorksPick | null {
  if (!pick || !answer) return null;
  const notices = answer.notices
    .filter((work) => pick.ids.includes(work.id))
    .sort(
      (a, b) =>
        Number(b.kind === "disruption") - Number(a.kind === "disruption") ||
        Number(b.severe) - Number(a.severe),
    )
    .slice(0, limit);
  return notices.length > 0 ? { notices, lng: pick.lng, lat: pick.lat } : null;
}
