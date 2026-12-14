import { TRAIN_CATEGORIES, TrainCategory } from "@gerlines/schema";
import { ANSWER_VERSIONS_LISTED, type AnswerSource } from "@gerlines/schema/sources";
import { z } from "zod";
import { toolError } from "../errors.ts";
import { handleSchema } from "../ledger.ts";
import { type BlockSource, LICENCE_ID, LICENCE_URL, type SourcesOf } from "../result.ts";
import { asThirdParty, dataText, SHORT_MAX, thirdPartyText } from "../text.ts";
import { ToolFailure } from "../tool.ts";

export const berlinInstant = z.iso
  .datetime({ offset: true, precision: 0 })
  .describe("ISO 8601 time in Europe/Berlin with its offset");
export const serviceDay = z.iso.date().describe("Berlin service day, YYYY-MM-DD");
/** Bounds that hold for any answer: a delay or duration within about 69 days, a count under a billion. */
export const MINUTES_MAX = 99_999;
export const COUNT_MAX = 999_999_999;
/** Decimals of every number that is not whole, so its JSON text has a known width. */
export const DECIMALS = 1;
/** The JSON Schema keyword that states those decimals. */
export const DECIMALS_KEY = "x-decimals";

/**
 * Exactly the double nearest to a whole number of tenths, as `Math.round(x * 10) / 10` gives it, so
 * its JSON text has at most one decimal: 2.3 passes, 2.3000000000000003 and 12.30000000001 do not.
 */
function hasTenthsOnly(value: number): boolean {
  return Number.isFinite(value) && Math.round(value * 10) / 10 === value;
}

/**
 * A number with at most one decimal. Not `multipleOf(0.1)`: JSON Schema validators (AJV in the MCP
 * SDK's client among them) test `multipleOf: 0.1` by floating-point division and refuse 2.3, so the
 * JSON Schema states the decimals as `x-decimals` and the check stays in the schema's own parse.
 */
export function tenths(schema: z.ZodNumber) {
  return schema
    .refine(hasTenthsOnly, { message: "must have at most one decimal" })
    .meta({ [DECIMALS_KEY]: DECIMALS });
}

export const minutes = tenths(z.number().min(-MINUTES_MAX).max(MINUTES_MAX)).describe("minutes");
export const wholeMinutesSchema = z.int().min(-MINUTES_MAX).max(MINUTES_MAX);
export const percentage = tenths(z.number().min(0).max(100));
export const count = z.int().min(0).max(COUNT_MAX);
export const category = TrainCategory;
export const categories = z.array(TrainCategory).max(TRAIN_CATEGORIES.length);
export const thirdPartyName = thirdPartyText();
/** Lines, products, train numbers and platforms: short labels. */
export const shortName = thirdPartyText(SHORT_MAX);

export const trainHandle = handleSchema("train");
export const stationHandle = handleSchema("station");
export const lineHandle = handleSchema("line");
export const placeHandle = handleSchema("place");
export const operatorHandle = handleSchema("operator");
export const journeyHandle = handleSchema("journey");

export const CATEGORY_TEXT =
  "Categories: hsr high-speed (ICE and the like), ld other long-distance (IC, EC, FLX), night night trains, rfast fast regional (RE, IRE, MEX), reg regional (RB), sbahn S-Bahn, urban metro and tram, bus, other.";

export const TIME_TEXT =
  "Every time is ISO 8601 in Europe/Berlin with its offset. A null value is missing in the source: say it is not known, never zero or on time.";

/** DELFI pads trip numbers with zeros (015510); trains are known by the number without them. */
export function trainNumber(number: string | null | undefined): string | null {
  return number === null || number === undefined ? null : number.replace(/^0+(?=\d)/, "");
}

/** A train number as the statistics and reliability routes take it, or null. */
export function routeTrainNumber(number: string | null | undefined): string | null {
  const plain = trainNumber(number);
  return plain !== null && /^[0-9A-Za-z]{1,12}$/.test(plain) ? plain : null;
}

/** An operator id as the statistics routes take it, or null. */
export function operatorIdOf(id: string | null | undefined): string | null {
  return id !== null && id !== undefined && /^[a-z0-9][a-z0-9-]{0,79}$/.test(id) ? id : null;
}

/** The operator id and line name of a search line id (`national-express:RE1`). */
export function lineKey(id: string, line: string): { operatorId: string | null; line: string } {
  const separator = id.indexOf(":");
  const operatorId = separator > 0 ? id.slice(0, separator) : "";
  return {
    operatorId: /^[a-z0-9][a-z0-9-]{0,79}$/.test(operatorId) ? operatorId : null,
    line,
  };
}

export const NO_SOURCES = {
  dataTime: null,
  dataTimeKind: "none" as const,
  sourcesInAnswer: false,
  sources: [],
};

/**
 * Sources besides its timetable a statistic can name: the realtime feeds the recorder records that observe stops (13
 * with every key set, its 15 GTFS-RT feeds less the two of service alerts), the two backfilled archives, and one
 * more. Its timetable takes at most `ANSWER_VERSIONS_LISTED` entries, as many versions or one entry for more, so a
 * statistic of any length fits the cap of 20; a recorder with more feeds needs it raised.
 */
export const STATISTIC_FEEDS_MAX = 16;

/**
 * Sources each tool's results name, at most: what its route can name. A train detail its data, forecast and vehicle;
 * search a timetable, up to three display name sources, three place files and the aliases; a station a timetable
 * and its display name source; journeys the router's dataset, the index's timetable and the display name sources of
 * the stations named from it (station data, VG250); a statistic the recorded
 * and backfilled feeds of its rows and the timetable versions of their trips; the data status none of its own.
 */
export const SOURCES = {
  find: { kind: "block", max: 8 },
  station: { kind: "block", max: 2 },
  trainStatus: { kind: "train", max: 3 },
  statistics: { kind: "block", max: STATISTIC_FEEDS_MAX + ANSWER_VERSIONS_LISTED },
  journeys: { kind: "block", max: 4 },
  dataStatus: { kind: "none" },
} as const satisfies Record<string, SourcesOf>;

/**
 * The route's sources block as the result names it, every entry with its licence, attribution, version and days;
 * an answer without a block, from an API older than the block, names none. A block longer than the tool's cap is
 * refused, so no source is ever left out of a result.
 */
export function blockSources(
  block: readonly AnswerSource[] | undefined,
  cap: { readonly max: number },
): {
  sourcesInAnswer: boolean;
  sources: BlockSource[];
} {
  if (block === undefined) return { sourcesInAnswer: false, sources: [] };
  if (block.length > cap.max) {
    throw new ToolFailure(
      toolError("response_too_large", {
        message: `The answer names ${block.length} sources, more than the ${cap.max} this tool's result holds. Narrow the request.`,
      }),
    );
  }
  return {
    sourcesInAnswer: true,
    sources: block.map((source) => ({
      role: source.role,
      name: asThirdParty(dataText(source.name, 200)),
      attribution: asThirdParty(dataText(source.attribution, 300)),
      licence: LICENCE_ID.test(source.licence.id) ? source.licence.id : null,
      licenceUrl:
        source.licence.url !== null && LICENCE_URL.test(source.licence.url)
          ? source.licence.url
          : null,
      holders: [],
      version: source.version === null ? null : asThirdParty(dataText(source.version, 60)),
      from: source.from,
      to: source.to,
      versions: source.versions
        ? {
            count: source.versions.count,
            first: asThirdParty(dataText(source.versions.first, 60)),
            last: asThirdParty(dataText(source.versions.last, 60)),
          }
        : null,
    })),
  };
}
