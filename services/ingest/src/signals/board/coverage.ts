import {
  BOARD_COVERAGE_REASONS,
  type Board,
  type BoardCoverageReason,
  type BoardEvaCoverage,
} from "@gerlines/schema";
import type { BoardInput } from "./assemble.ts";

type State = Board["coverage"]["state"];

/** What a recorded answer held, by its stop count (null when not recorded). */
export const heldOf = (stops: number | null): "not_recorded" | "empty" | "stops" =>
  stops === null ? "not_recorded" : stops === 0 ? "empty" : "stops";

/**
 * What one EVA's answers can say: `none` before its first recorded answer, when every answer read is the empty
 * timetable (the source answers empty for that station number), or when the window has neither a plan hour nor a
 * change answer; `partial` when a plan hour of the window or a current change answer is missing; `complete` else.
 */
function evaCoverage(input: BoardInput, eva: number, freshS: number): BoardEvaCoverage {
  const since = input.recordedSince.find((item) => item.eva === eva)?.at ?? null;
  if (since === null || since > input.at) {
    return { eva, state: "none", reasons: ["before_recording"] };
  }
  const slots = input.slots.filter((slot) => slot.eva === eva);
  const change = input.changes.find((answer) => answer.eva === eva) ?? null;
  const counts = [
    ...slots.flatMap((slot) => (slot.stops === null ? [] : [slot.stops])),
    ...(change ? [change.stops.length] : []),
  ];
  if (counts.length > 0 && counts.every((count) => count === 0)) {
    return { eva, state: "none", reasons: ["source_empty"] };
  }
  const window = slots.filter((slot) => slot.inWindow);
  const reasons: BoardCoverageReason[] = [];
  if (window.some((slot) => slot.knownAt === null)) reasons.push("plan_not_recorded");
  if (change === null) reasons.push("changes_not_recorded");
  else if (input.at - change.observedAt > freshS * 1000) reasons.push("changes_stale");
  const nothing = change === null && window.every((slot) => slot.knownAt === null);
  const state: State = nothing ? "none" : reasons.length > 0 ? "partial" : "complete";
  return { eva, state, reasons };
}

/** The board's coverage: `none` when every EVA has none, `complete` when every EVA is complete, else `partial`. */
export function coverageOf(input: BoardInput, freshS: number): Board["coverage"] {
  const evas = input.evas.map((eva) => evaCoverage(input, eva, freshS));
  const all = (state: State) => evas.every((item) => item.state === state);
  const found = new Set(evas.flatMap((item) => item.reasons));
  return {
    state: all("none") ? "none" : all("complete") ? "complete" : "partial",
    reasons: BOARD_COVERAGE_REASONS.filter((reason) => found.has(reason)),
    evas,
  };
}
