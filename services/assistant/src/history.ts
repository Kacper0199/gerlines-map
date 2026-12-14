import {
  type ChatRequest,
  LedgerPart,
  NoticePart,
  QUESTION_MAX,
  visibleText,
} from "@gerlines/assistant-contract";

export interface Earlier {
  readonly role: "user" | "assistant";
  readonly text: string;
}

export interface Conversation {
  /** The newest message of the viewer. */
  readonly question: string;
  /** The messages before it that still reach a model, oldest first. */
  readonly earlier: readonly Earlier[];
  /** The newest id ledger an answer of the conversation carried, unchecked. */
  readonly ledger: unknown;
  /** The number the first tool result of this question is shown under. */
  readonly firstCall: number;
}

/** Earlier messages a model reads, and how much of each. */
export const EARLIER_MESSAGES = 6;
export const EARLIER_CHARS = 1500;

type Message = ChatRequest["messages"][number];

function textOf(message: Message): string {
  const parts = message.parts as { type: string; text?: string; data?: unknown }[];
  if (message.role === "user") {
    return parts
      .flatMap((part) => (part.type === "text" && typeof part.text === "string" ? [part.text] : []))
      .join("\n");
  }
  const notices = parts.flatMap((part) => {
    const notice = part.type === "data-notice" ? NoticePart.safeParse(part.data) : null;
    return notice?.success ? [notice.data.text] : [];
  });
  return [visibleText(parts), ...notices].filter((text) => text !== "").join("\n");
}

/**
 * What the service reads of the conversation the browser sends back: the newest question, the
 * text of the last few messages, and the id ledger of the newest answer. Tool results of earlier
 * questions are not in it; nothing here is kept after the answer.
 */
export function conversationOf(messages: ChatRequest["messages"]): Conversation | null {
  const last = messages.at(-1);
  if (last === undefined || last.role !== "user") return null;
  const question = textOf(last).trim();
  if (question === "") return null;
  let ledger: unknown = null;
  let firstCall = 0;
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const part of message.parts as { type: string; data?: unknown }[]) {
      if (part.type !== "data-ledger") continue;
      const parsed = LedgerPart.safeParse(part.data);
      if (!parsed.success) continue;
      ledger = parsed.data.snapshot;
      firstCall = parsed.data.calls ?? 0;
    }
  }
  const earlier = messages
    .slice(0, -1)
    .map((message) => ({ role: message.role, text: textOf(message).trim() }))
    .filter((message) => message.text !== "")
    .slice(-EARLIER_MESSAGES)
    .map((message) => ({
      role: message.role,
      text: message.text.slice(0, message.role === "user" ? QUESTION_MAX : EARLIER_CHARS),
    }));
  return { question, earlier, ledger, firstCall };
}
