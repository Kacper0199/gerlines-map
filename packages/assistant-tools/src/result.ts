import { ANSWER_SOURCE_ROLES } from "@gerlines/schema/sources";
import { z } from "zod";
import { ownText, thirdPartyText } from "./text.ts";

export const TOOL_NAMES = [
  "find",
  "station",
  "train_status",
  "stats",
  "segment_profile",
  "journeys",
  "journey_reliability",
  "data_status",
  "station_board",
  "running_trains",
  "lines",
  "line_profile",
  "warnings",
  "outlook",
  "disruption_durations",
] as const;

export const ToolName = z.enum(TOOL_NAMES);
export type ToolName = z.infer<typeof ToolName>;

/**
 * Why a tool call gave no data. Input codes come before any request; the others map the API's
 * answer. `retryable` says whether the same call may succeed later.
 */
export const TOOL_ERROR_CODES = [
  "invalid_input",
  "unknown_handle",
  "wrong_handle_kind",
  "no_journey_stop",
  "ledger_full",
  "not_found",
  "stop_not_found",
  "router_rejected",
  "api_rejected_input",
  "option_unavailable",
  "rate_limited",
  "client_busy",
  "busy",
  "unavailable",
  "not_configured",
  "upstream_error",
  "timeout",
  "aborted",
  "api_unreachable",
  "response_too_large",
  "contract_mismatch",
  "internal_error",
] as const;

export const ToolErrorCode = z.enum(TOOL_ERROR_CODES);
export type ToolErrorCode = z.infer<typeof ToolErrorCode>;

const isoTime = z.iso.datetime({ offset: true, precision: 0 });

/** A route template as the provenance names it, such as `/api/v1/trains/{id}`. */
const routeTemplate = z
  .string()
  .max(60)
  .regex(/^\/api\/v1\/[A-Za-z0-9/{}_.-]+$/);

export const ISSUE_PATH = /^[A-Za-z0-9_.]{0,80}$/;

export const ToolIssue = z.strictObject({
  path: z.string().max(80).regex(ISSUE_PATH),
  message: ownText(200),
});

export const ToolError = z.strictObject({
  code: ToolErrorCode,
  message: ownText(400),
  retryable: z.boolean(),
  retryAfterSeconds: z.int().nonnegative().nullable(),
  issues: z.array(ToolIssue).max(10),
  httpStatus: z.int().min(100).max(599).nullable(),
  apiCode: z
    .string()
    .max(40)
    .regex(/^[a-z_]{1,40}$/)
    .nullable(),
});

export type ToolError = z.infer<typeof ToolError>;

/**
 * A licence as the source table names it: an SPDX id or LicenseRef, or up to four of them joined by AND, OR or WITH
 * (the EVA list of traines.eu is `CC-BY-4.0 AND ODbL-1.0`).
 */
export const LICENCE_ID = /^[A-Za-z0-9.+-]{1,80}(?: (?:AND|OR|WITH) [A-Za-z0-9.+-]{1,80}){0,3}$/;

/** A licence URL: https, then no white space, control, format or private-use character. */
export const LICENCE_URL = /^https:\/\/[^\s\p{Cc}\p{Cf}\p{Co}\p{Cs}]+$/u;

/** The roles of a train detail's provenance. */
export const TRAIN_SOURCE_ROLES = ["data", "forecast", "vehicle"] as const;

/** The roles of a route's sources block, as `@gerlines/schema/sources` names them. */
export const BLOCK_SOURCE_ROLES = ANSWER_SOURCE_ROLES;

export const SOURCE_ROLES = [...TRAIN_SOURCE_ROLES, ...BLOCK_SOURCE_ROLES] as const;

/** Most sources a result of any tool names; each tool states its own cap below it. */
export const PROVENANCE_SOURCES_MAX = 16;

const day = z.iso.date();

const licence = z
  .string()
  .max(120)
  .regex(LICENCE_ID)
  .nullable()
  .describe("SPDX id, LicenseRef or an SPDX expression of them (CC-BY-4.0 AND ODbL-1.0)");
const licenceUrl = z.string().max(200).regex(LICENCE_URL).nullable();

/**
 * One source of a train detail as its provenance names it, with the holders its licence asks to name. A field the
 * answer does not give is null; nothing is filled in from elsewhere.
 */
export const TrainSource = z.strictObject({
  role: z.enum(TRAIN_SOURCE_ROLES),
  name: thirdPartyText(200),
  attribution: thirdPartyText(300).nullable(),
  licence,
  licenceUrl,
  holders: z.array(thirdPartyText(200)).max(4),
});

/**
 * One entry of a route's sources block, as the answer gives it. A block names no holders; `holders` stays as an empty
 * list, so every source of a result has the same fields.
 */
export const BlockSource = z.strictObject({
  role: z.enum(BLOCK_SOURCE_ROLES),
  name: thirdPartyText(200),
  attribution: thirdPartyText(300),
  licence,
  licenceUrl,
  holders: z.array(thirdPartyText(200)).max(0),
  version: thirdPartyText(60)
    .nullable()
    .describe(
      "The version the data comes from (a timetable's feed version, a router dataset); null when none is named",
    ),
  from: day
    .nullable()
    .describe("First service day of this source the answer read; null when not by day"),
  to: day
    .nullable()
    .describe("Last service day of this source the answer read; null when not by day"),
  versions: z
    .strictObject({
      count: z.int().min(2).max(999),
      first: thirdPartyText(60),
      last: thirdPartyText(60),
    })
    .nullable()
    .describe(
      "Only on an entry that stands for more versions of one source than are listed one by one: how many, the first and the last; null otherwise",
    ),
});

export const ResultSource = z.union([TrainSource, BlockSource]);

export type TrainSource = z.infer<typeof TrainSource>;
export type BlockSource = z.infer<typeof BlockSource>;
export type ResultSource = TrainSource | BlockSource;

/** Which sources a tool's results name, and at most how many. */
export type SourcesOf =
  | { readonly kind: "train"; readonly max: number }
  | { readonly kind: "block"; readonly max: number }
  | { readonly kind: "none" };

function sourcesSchema(sources: SourcesOf) {
  if (sources.kind === "train") return z.array(TrainSource).max(sources.max);
  if (sources.kind === "block") return z.array(BlockSource).max(sources.max);
  return z.array(BlockSource).max(0);
}

/**
 * Where a result comes from: the routes called, when the tool fetched them, the data time the
 * answer itself states (`dataTime`, with `dataTimeKind` naming which field it is), and the sources
 * the answer names. `sourcesInAnswer` is false when the route's answer names none, which means an API older than
 * the sources blocks: the API makes the assistant's client wait a block's whole deadline and refuses it (503, the
 * tool error `busy`) rather than answer without the block.
 */
const provenanceFields = {
  routes: z
    .array(routeTemplate)
    .max(3)
    .describe("Routes called; empty when the tool could answer without one"),
  fetchedAt: isoTime,
  dataTime: isoTime.nullable(),
  dataTimeKind: z
    .enum([
      "feed_observed",
      "statistics_refreshed",
      "status_checked",
      "reliability_refreshed",
      "none",
    ])
    .describe(
      "feed_observed: when the live feed last answered for this train; statistics_refreshed: when the rollups were last refreshed; status_checked: when the API read the data status; reliability_refreshed: when the punctuality rollups were refreshed; none: the answer states no data time",
    ),
  sourcesInAnswer: z.boolean(),
};

export function provenanceSchema(sources: SourcesOf) {
  return z.strictObject({
    ...provenanceFields,
    sources: sourcesSchema(sources),
  });
}

/** The provenance of any tool's result. */
export const Provenance = z.strictObject({
  ...provenanceFields,
  sources: z.array(ResultSource).max(PROVENANCE_SOURCES_MAX),
});

export type Provenance = z.infer<typeof Provenance>;

export function successSchema<D extends z.ZodType>(tool: ToolName, data: D, sources: SourcesOf) {
  return z.strictObject({
    ok: z.literal(true),
    tool: z.literal(tool),
    data,
    provenance: provenanceSchema(sources),
  });
}

export const ErrorResult = z.strictObject({
  ok: z.literal(false),
  tool: ToolName,
  error: ToolError,
  routes: z.array(routeTemplate).max(3),
  fetchedAt: isoTime,
});

export type ErrorResult = z.infer<typeof ErrorResult>;

export interface SuccessResult<D> {
  readonly ok: true;
  readonly tool: ToolName;
  readonly data: D;
  readonly provenance: Provenance;
}

export type ToolResult<D> = SuccessResult<D> | ErrorResult;

/** The text a model adapter sends for a result, and the measure of every size budget. */
export function resultText(result: ToolResult<unknown>): string {
  return JSON.stringify(result);
}
