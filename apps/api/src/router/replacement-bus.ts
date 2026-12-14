import type { LegIdentity } from "./categories.ts";

const REPLACEMENT_ROUTE_TYPE = 714;
/** A bus filed under a regional rail line (RE1, RB86, MEX12), or as SEV alone or for such a line; SEV52 is a tram's. */
const RAIL_LINE = /^(?:IRE|RE|RB|RS|MEX) ?\d|^SEV(?: ?(?:IRE|RE|RB|RS|MEX|S) ?\d.*)?$/iu;
const S_LINE = /^S ?\d/iu;
/** Express buses are called S too, so an S line counts only with a railway as its operator. */
const RAILWAY = /S-Bahn|\bSEV\b|^DB Regio|^Nahreisezug$/iu;
/** Its buses (EXB) run for closed long-distance lines only. */
const LONG_DISTANCE_RAILWAY = /^DB Fernverkehr/iu;

/**
 * Whether a bus leg replaces a train. DELFI marks none of them (no route type 714 in the feed of 2026-11-09); it files
 * them under the line they replace: all 205 bus routes named RE and 272 of 274 named RB carry the name of a rail line.
 * A coach never counts.
 */
export function isReplacementBus(leg: LegIdentity): boolean {
  if (leg.mode !== "BUS") return false;
  const name = leg.displayName?.trim() ?? "";
  const operator = leg.agencyName ?? "";
  return (
    leg.routeType === REPLACEMENT_ROUTE_TYPE ||
    RAIL_LINE.test(name) ||
    LONG_DISTANCE_RAILWAY.test(operator) ||
    (S_LINE.test(name) && RAILWAY.test(operator))
  );
}
