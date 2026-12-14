import { z } from "zod";
import { AnswerSources } from "./sources.ts";

/**
 * One Berlin calendar day as the time dock draws it: the trains running at every quarter hour with the share of them
 * at least six minutes late, and the marks of the day (weather warnings, the fastest rises of delay). Nothing after
 * `at` is in the answer.
 */
export const DAY_RIBBON_PATH = "/api/v1/stats/day-ribbon";
export const RIBBON_STEP_SECONDS = 900;
/** DB's punctuality threshold, the one the map's delay classes use. */
export const RIBBON_LATE_SECONDS = 360;

const Instant = z.iso.datetime();
const Count = z.int().nonnegative();

/** The trains running at the quarter hour: all, those with a recorded delay, and those of them at least 6 min late. */
export const RibbonQuarter = z.strictObject({ running: Count, measured: Count, late: Count });
export type RibbonQuarter = z.infer<typeof RibbonQuarter>;

/** The first DWD warning of a kind and level comes into force anywhere in Germany, or the last one ends. */
export const RibbonWarningMark = z.strictObject({
  kind: z.literal("warning"),
  at: Instant,
  edge: z.enum(["begins", "ends"]),
  level: z.literal([1, 2, 3, 4]),
  eventCode: z.string().min(1).max(40),
  /** The name of the event exactly as issued, by language. */
  names: z.array(z.strictObject({ language: z.string().min(2).max(10), name: z.string().min(1) })),
});
export type RibbonWarningMark = z.infer<typeof RibbonWarningMark>;

/** An hour in which the late share rose fastest; `at` is where it starts. */
export const RibbonRiseMark = z.strictObject({
  kind: z.literal("rise"),
  at: Instant,
  to: Instant,
  from: RibbonQuarter,
  until: RibbonQuarter,
});
export type RibbonRiseMark = z.infer<typeof RibbonRiseMark>;

export const RibbonMark = z.discriminatedUnion("kind", [RibbonWarningMark, RibbonRiseMark]);
export type RibbonMark = z.infer<typeof RibbonMark>;

export const DayRibbon = z.strictObject({
  date: z.iso.date(),
  at: Instant,
  /** Midnight that starts the day in Berlin; the day has 92 or 100 quarter hours when the clocks change. */
  start: Instant,
  stepSeconds: z.literal(RIBBON_STEP_SECONDS),
  /** Null where the quarter hour lies after `at` or no realtime was recorded. */
  quarters: z.array(RibbonQuarter.nullable()).min(92).max(100),
  /** Quarter hours of the day up to `at`, and those of them with recorded realtime. */
  elapsed: Count,
  recorded: Count,
  marks: z.array(RibbonMark),
  /** False when no warning file of the day was recorded by `at`: no warning marks then means unknown, not none. */
  warningsRecorded: z.boolean(),
  warningsCredit: z.string().min(1),
  sources: AnswerSources.optional(),
});
export type DayRibbon = z.infer<typeof DayRibbon>;
