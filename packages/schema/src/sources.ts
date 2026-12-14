import { z } from "zod";
import { SourceLicence } from "./train-detail.ts";

/**
 * The sources block of an answer : every source whose rows or files the answer really read, each with
 * its licence, the attribution line that stands beside its data and the time its data refers to, so a client cites
 * without a table of its own. The search, statistics, journeys and reliability answers carry it as `sources`;
 * answers older than this block carry none. Names, licences and lines are those of the `source` table, which every
 * loader writes from docs/data-sources.md; a file the API reads itself (the places of search) is named from the
 * same document.
 *
 * `timetable`: the timetable version an answer was read from. `observations`: stop observations a statistic counts,
 * recorded from a live feed or backfilled from an archive, with the first and last service day of this source in
 * the answer. `names`: station names shown in place of the timetable's own (DB StaDa, BKG VG250 towns).
 * `places`: the geo base of search's places. `aliases`: other-language names through which search found a place or
 * station. `router`: the dataset the journey router was built from.
 */
export const ANSWER_SOURCE_ROLES = [
  "timetable",
  "observations",
  "names",
  "places",
  "aliases",
  "router",
] as const;

/** Most sources one answer names. */
export const ANSWER_SOURCES_MAX = 40;

/**
 * Versions of one source listed one by one; beyond them the source has one entry with `versions`. Four weekly
 * timetables are a month of statistics; a longer period names its timetable in one entry, so a statistic names at
 * most four timetable entries whatever its length.
 */
export const ANSWER_VERSIONS_LISTED = 4;

const Label = z.string().trim().min(1).max(500);
const Day = z.iso.date();
const WebLink = z.url({ protocol: /^https$/, hostname: z.regexes.domain });

export const AnswerSourceRole = z.enum(ANSWER_SOURCE_ROLES);

export const AnswerSource = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{1,62}$/),
  role: AnswerSourceRole,
  name: Label,
  /** The line that stands beside the data, word for word. */
  attribution: Label,
  licence: SourceLicence,
  /** The source's own page over https; null when it has none. */
  link: WebLink.nullable(),
  /**
   * The version the data comes from: a timetable's feed version, a file's edition, a router dataset; null for feeds
   * and for an entry that stands for more versions than are listed (`versions` says which).
   */
  version: Label.nullable(),
  /** The first and last service day the answer read of this source; null when its data is not by day. */
  from: Day.nullable(),
  to: Day.nullable(),
  /**
   * Present only on an entry that stands for more than `ANSWER_VERSIONS_LISTED` versions of one source: how many it
   * read (for an answer joined from others, such as reliability, the sum of theirs) and the first and last of them
   * by their days. Up to that many, each version has an entry of its own.
   */
  versions: z.object({ count: z.int().min(2), first: Label, last: Label }).optional(),
});

export const AnswerSources = z.array(AnswerSource).max(ANSWER_SOURCES_MAX);

export type AnswerSourceRole = z.infer<typeof AnswerSourceRole>;
export type AnswerSource = z.infer<typeof AnswerSource>;
