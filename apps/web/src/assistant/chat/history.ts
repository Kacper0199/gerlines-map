import { type AssistantUIMessage, RequestMessage } from "@gerlines/assistant-contract";
import { HISTORY_KEY } from "../history-key.ts";

export const CONVERSATIONS_MAX = 20;
const TITLE_MAX = 80;

export interface Conversation {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: number;
  readonly messages: readonly AssistantUIMessage[];
}

export type HistoryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function isConversation(value: unknown): value is Conversation {
  const held = value as Partial<Conversation> | null;
  return (
    typeof held?.id === "string" &&
    typeof held.title === "string" &&
    typeof held.updatedAt === "number" &&
    RequestMessage.array().min(1).safeParse(held.messages).success
  );
}

/** The map time the newest answer of a conversation was made for; null for one without an answer of a known time. */
export function mapTimeOf(conversation: Conversation): number | null {
  const at = conversation.messages.findLast(
    (message) => message.role === "assistant" && message.metadata?.at,
  )?.metadata?.at;
  return at ? Date.parse(at) : null;
}

export function titleOf(question: string): string {
  const line = question.replace(/\s+/g, " ").trim();
  return line.length <= TITLE_MAX ? line : `${line.slice(0, TITLE_MAX - 1).trimEnd()}…`;
}

export function readHistory(storage: HistoryStorage | undefined): Conversation[] {
  try {
    const held: unknown = JSON.parse(storage?.getItem(HISTORY_KEY) ?? "[]");
    return Array.isArray(held) ? held.filter(isConversation) : [];
  } catch {
    return [];
  }
}

function store(storage: HistoryStorage | undefined, kept: readonly Conversation[]): boolean {
  try {
    if (kept.length === 0) storage?.removeItem(HISTORY_KEY);
    else storage?.setItem(HISTORY_KEY, JSON.stringify(kept));
    return true;
  } catch {
    return kept.length === 0;
  }
}

/** Newest first, at most twenty; the oldest go while the browser refuses the size. Returns what is kept. */
export function writeHistory(
  conversations: readonly Conversation[],
  storage: HistoryStorage | undefined,
): Conversation[] {
  let kept = conversations
    .toSorted((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, CONVERSATIONS_MAX);
  while (!store(storage, kept)) kept = kept.slice(0, -1);
  return kept;
}

export function withConversation(
  conversations: readonly Conversation[],
  next: Conversation,
): Conversation[] {
  return [next, ...conversations.filter((conversation) => conversation.id !== next.id)];
}
