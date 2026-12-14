import type { JourneyOptionNote } from "@gerlines/schema/journeys";
import { EXPERIMENTAL_JOURNEY_OPTIONS, type ExperimentalJourneyOption } from "../router/config.ts";
import type { JourneyQuery } from "./query.ts";

const REASON: Readonly<Record<ExperimentalJourneyOption, JourneyOptionNote["reason"]>> = {
  bikes: "bike_flags_sparse",
  stepFree: "no_step_free_data",
};

/** Why each option is off, measured on the DELFI feed of 2026-11-02 and the router run on it. */
const OFF: Readonly<Record<ExperimentalJourneyOption, string>> = {
  bikes:
    "Bicycle carriage is off on this server. The timetable marks it on 16 % of rail trips (22,789 of 141,536 in the DELFI feed of 2026-11-02), and the router reads an unmarked trip as one without bicycles, so most trains would wrongly read as not carrying them.",
  stepFree:
    "Step-free routing is off on this server. The timetable marks no rail trip and no station as step-free, so the router could only change the walking between platforms and could not promise a step-free journey.",
};

/** What an answer that used an allowed option must say the data lacks. */
const ON: Readonly<Record<ExperimentalJourneyOption, string>> = {
  bikes:
    "Only trains the timetable marks as carrying bicycles were used. It marks 16 % of rail trips (DELFI feed of 2026-11-02), so journeys on trains that carry bicycles without a mark are missing from this answer.",
  stepFree:
    "Only the walking between platforms follows the wheelchair profile. The timetable marks no rail trip and no station as step-free, so these journeys are not known to be step-free.",
};

function used(
  query: Pick<JourneyQuery, ExperimentalJourneyOption>,
): readonly ExperimentalJourneyOption[] {
  return EXPERIMENTAL_JOURNEY_OPTIONS.filter((option) => query[option] === true);
}

/**
 * The options a query turns on that the server keeps off, each with its reason: missing data must
 * read neither as a negative nor as a promise. An option sent as false asks for nothing.
 */
export function unavailableOptions(
  query: Pick<JourneyQuery, ExperimentalJourneyOption>,
  enabled: readonly ExperimentalJourneyOption[],
): JourneyOptionNote[] {
  return used(query)
    .filter((option) => !enabled.includes(option))
    .map((option) => ({ option, reason: REASON[option], message: OFF[option] }));
}

/** The notices of an answer that used options the server allows: what the data lacks for each. */
export function optionNotices(
  query: Pick<JourneyQuery, ExperimentalJourneyOption>,
): JourneyOptionNote[] {
  return used(query).map((option) => ({ option, reason: REASON[option], message: ON[option] }));
}
