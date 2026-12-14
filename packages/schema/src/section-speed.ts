import { z } from "zod";
import { AnswerSources } from "./sources.ts";

/**
 * `GET /api/v1/sections/fastest?from=&to=&at=`: how fast trains were recorded between two neighbouring stops in the
 * service days up to `at`, for the train card's speed row. The answer holds a run time, not a speed: the length of the
 * track is the client's, from the route it draws. Nothing in it is a speed limit.
 */
export const SECTION_FASTEST_PATH = "/api/v1/sections/fastest";

export const SECTION_DAYS = 28;
/** The run time served is one that at least this many runs reached, so a single wrong time never sets it. */
export const SECTION_FASTEST_RUNS = 3;
/** Runs a section needs before its fastest run time is served. */
export const SECTION_MIN_RUNS = 20;
/** Recorded times under this share of the timetable's are taken for errors of the source and left out. */
export const SECTION_PLAUSIBLE_SHARE = 0.75;

const count = z.int().nonnegative();

export const SectionFastest = z
  .object({
    from: z.uuid(),
    to: z.uuid(),
    at: z.iso.datetime(),
    /** The service days read and how many of them had a run on the section. */
    days: z.object({ from: z.iso.date(), to: z.iso.date(), observed: count }),
    runs: count,
    minRuns: z.literal(SECTION_MIN_RUNS),
    reachedBy: z.literal(SECTION_FASTEST_RUNS),
    /** Seconds from the departure to the arrival, of sources that give whole minutes; null below `minRuns`. */
    runSeconds: z.int().positive().nullable(),
    sources: AnswerSources.optional(),
  })
  .refine((answer) => answer.runSeconds === null || answer.runs >= answer.minRuns, {
    path: ["runSeconds"],
    message: "a run time of too few runs",
  });

export type SectionFastest = z.infer<typeof SectionFastest>;

export function sectionFastestUrl(from: string, to: string, at: string): string {
  return `${SECTION_FASTEST_PATH}?${new URLSearchParams({ from, to, at })}`;
}
