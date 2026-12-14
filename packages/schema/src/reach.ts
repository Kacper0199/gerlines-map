import { z } from "zod";
import { REACH_MAX_MINUTES } from "./constants.ts";
import { STOP_ID_PATTERN } from "./search.ts";
import { AnswerSources } from "./sources.ts";

export { REACH_MAX_MINUTES } from "./constants.ts";

/** How far by train: every station a traveller reaches from one station within a time, by the timetable. */
export const REACH_PATH = "/api/v1/reach";
export const REACH_MIN_MINUTES = 15;
/** Departures are searched from the next full quarter hour, so one answer serves everybody who asks within it. */
export const REACH_STEP_MS = 900_000;

const Instant = z.iso.datetime();
const Label = z.string().trim().min(1).max(500);

/**
 * `[stop place id, name, longitude, latitude, minutes, changes]`. The minutes run from `departAt` and end when the
 * traveller could board a next train at the station: the router counts its change time (2 or 5 minutes at nearly
 * every station), so the arrival itself is that much earlier.
 */
export const ReachStation = z.tuple([
  z.uuid(),
  Label,
  z.number().min(-180).max(180),
  z.number().min(-90).max(90),
  z.int().min(0).max(REACH_MAX_MINUTES),
  z.int().min(0).max(20),
]);

export const ReachResponse = z.strictObject({
  from: z.strictObject({ stopId: z.string().regex(STOP_ID_PATTERN), id: z.uuid().nullable() }),
  /** The quarter hour the search leaves at, at or after the asked instant. */
  departAt: Instant,
  /** The minutes the answer covers: those asked for, or the router's own limit when that is lower. */
  maxMinutes: z.int().min(1).max(REACH_MAX_MINUTES),
  /** Nearest first; the origin and stations reached on foot alone are left out. */
  stations: z.array(ReachStation),
  sources: AnswerSources.optional(),
});

export type ReachStation = z.infer<typeof ReachStation>;
export type ReachResponse = z.infer<typeof ReachResponse>;

/** The quarter hour at or after an instant. */
export function reachDeparture(atMs: number): number {
  return Math.ceil(atMs / REACH_STEP_MS) * REACH_STEP_MS;
}
