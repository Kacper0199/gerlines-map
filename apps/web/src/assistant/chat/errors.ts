import { ErrorBody, type ErrorCode } from "@gerlines/assistant-contract";
import type { AssistantCopy } from "@gerlines/i18n/assistant";

export interface ChatFailure {
  /**
   * The code of the service's refusal, `timeout` when the chat stopped waiting at its deadline, or `network` when the
   * answer never came or broke off.
   */
  readonly code: ErrorCode | "network" | "timeout";
  readonly retryAfterSeconds: number | null;
}

const BROKEN: ChatFailure = { code: "network", retryAfterSeconds: null };
const LATE: ChatFailure = { code: "timeout", retryAfterSeconds: null };

/** The refusal behind a chat error: the hook puts the body of a refused request into the error's message. */
export function failureOf(error: Error): ChatFailure {
  if (error.name === "ChatDeadlineError") return LATE;
  try {
    const parsed = ErrorBody.safeParse(JSON.parse(error.message));
    return parsed.success ? parsed.data.error : BROKEN;
  } catch {
    return BROKEN;
  }
}

export function failureText(copy: AssistantCopy, code: ChatFailure["code"]): string {
  const texts: Record<ChatFailure["code"], string> = {
    invalid_request: copy.errorInvalid,
    question_too_long: copy.errorTooLong,
    disabled: copy.offDisabled,
    budget_spent: copy.offBudget,
    rate_limited: copy.errorRate,
    session_limit: copy.errorSession,
    busy: copy.errorBusy,
    access_required: copy.errorAccess,
    internal_error: copy.errorInternal,
    network: copy.errorNetwork,
    timeout: copy.errorTimeout,
  };
  return texts[code];
}

const FINAL: readonly ChatFailure["code"][] = [
  "invalid_request",
  "question_too_long",
  "session_limit",
  "access_required",
];

/** Whether the same question can succeed later in this visit. */
export function canRetry(code: ChatFailure["code"]): boolean {
  return !FINAL.includes(code);
}
