import type { ToolError, ToolErrorCode } from "./result.ts";
import { dataText } from "./text.ts";

const MESSAGES: Record<ToolErrorCode, string> = {
  invalid_input: "The tool input is not valid; see issues. Correct the input and call again.",
  unknown_handle:
    "This handle was not returned by any tool in this conversation. Use only handles from earlier results; find the item first.",
  wrong_handle_kind:
    "This handle stands for another kind of item (T train, S station, L line, P place, O operator, J journey).",
  no_journey_stop:
    "The journey planner has no stop for this station, so no journey can be searched from or to it. Say so; do not invent a route.",
  ledger_full:
    "This conversation holds the most handles it may. Answer with what is known or start a new conversation.",
  not_found: "The API has no data for this item. Say that it is missing; do not guess.",
  stop_not_found:
    "The journey planner's timetable has no stop for this origin or destination. Say that the planner has no data for it.",
  router_rejected:
    "The journey planner cannot answer this query, for example for a time outside its timetable.",
  api_rejected_input: "The API refused these parameters; see issues.",
  option_unavailable:
    "The journey planner keeps this option off: the timetable lacks the data (issues name the option and the reason). Plan without it and say so.",
  rate_limited: "Too many requests right now. Wait retryAfterSeconds before calling again.",
  client_busy:
    "A journeys request of this conversation is still running. Wait retryAfterSeconds, then call once more.",
  busy: "The service is busy. Wait retryAfterSeconds and try once more, or answer without it.",
  unavailable:
    "This data is unavailable right now. Say so plainly; do not fill in values from memory.",
  not_configured:
    "This part of GerLines is not running on this server. Say that the data is not available here.",
  upstream_error: "The API failed on this request. Say that the data could not be read.",
  timeout: "The API did not answer in time. Try once more or say that the data could not be read.",
  aborted: "The call was cancelled before the API answered.",
  api_unreachable: "The API could not be reached. Say that the data could not be read.",
  response_too_large: "The API answer was larger than a tool accepts. Narrow the request.",
  contract_mismatch:
    "The API answer did not match its published contract, so it was not used. Say that the data could not be read.",
  internal_error: "The tool failed. Say that the data could not be read.",
};

/** Server errors a later call may not meet; 501 and 505 say the request will never work. */
const RETRYABLE_STATUSES = new Set([429, 500, 502, 503, 504]);
/** Failures without an answer that a later call may not meet. */
const RETRYABLE_TRANSPORT = new Set<ToolErrorCode>(["timeout", "api_unreachable"]);

/**
 * Only a 429 or a passing server error (500, 502, 503 but `not_configured`, 504) and a timeout or
 * an unreachable API may succeed when called again; every 4xx, a 501 or 505 and every input or
 * ledger error will not.
 */
function retryableOf(code: ToolErrorCode, httpStatus: number | null): boolean {
  if (httpStatus === null) return RETRYABLE_TRANSPORT.has(code);
  return RETRYABLE_STATUSES.has(httpStatus) && code !== "not_configured";
}

export interface ErrorDetails {
  readonly message?: string;
  readonly retryAfterSeconds?: number | null;
  readonly issues?: readonly { path: string; message: string }[];
  readonly httpStatus?: number | null;
  readonly apiCode?: string | null;
  /**
   * Whether the same call may succeed later, for an error a caller makes without a request (a local
   * wait or a cap on calls in flight). Left out, it is derived from the HTTP status or the transport
   * failure.
   */
  readonly retryable?: boolean;
}

const API_CODE = /^[a-z_]{1,40}$/;

export function toolError(code: ToolErrorCode, details: ErrorDetails = {}): ToolError {
  const apiCode = details.apiCode && API_CODE.test(details.apiCode) ? details.apiCode : null;
  return {
    code,
    message: details.message ?? MESSAGES[code],
    retryable: details.retryable ?? retryableOf(code, details.httpStatus ?? null),
    retryAfterSeconds: details.retryAfterSeconds ?? null,
    issues: (details.issues ?? []).slice(0, 10).map((issue) => ({
      path: issue.path.replace(/[^A-Za-z0-9_.]/g, "").slice(0, 80),
      message: dataText(issue.message, 200),
    })),
    httpStatus: details.httpStatus ?? null,
    apiCode,
  };
}

const UNAVAILABLE_CODES = new Set([
  "live_unavailable",
  "search_unavailable",
  "status_unavailable",
  "router_unavailable",
  "unavailable",
]);
const BUSY_CODES = new Set(["router_busy", "stats_unavailable"]);

/** The tool error for an answer of the API that is not 200, from its status and its own error code. */
export function errorOfStatus(
  status: number,
  apiCode: string | null,
  retryAfterSeconds: number | null,
  issues: readonly { path: string; message: string }[] = [],
): ToolError {
  return toolError(codeOfStatus(status, apiCode), {
    httpStatus: status,
    apiCode,
    retryAfterSeconds,
    issues: status === 400 ? issues : [],
  });
}

function codeOfStatus(status: number, apiCode: string | null): ToolErrorCode {
  switch (status) {
    case 400:
      return apiCode === "option_unavailable" ? "option_unavailable" : "api_rejected_input";
    case 404:
      return apiCode === "stop_not_found" ? "stop_not_found" : "not_found";
    case 422:
      return "router_rejected";
    case 429:
      return apiCode === "client_busy" ? "client_busy" : "rate_limited";
    case 503:
      return codeOfUnavailable(apiCode);
    default:
      return "upstream_error";
  }
}

function codeOfUnavailable(apiCode: string | null): ToolErrorCode {
  if (apiCode === "not_configured") return "not_configured";
  if (apiCode !== null && BUSY_CODES.has(apiCode)) return "busy";
  if (apiCode === null || UNAVAILABLE_CODES.has(apiCode)) return "unavailable";
  return "upstream_error";
}
