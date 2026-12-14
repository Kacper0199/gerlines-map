import { Chat } from "@ai-sdk/react";
import {
  type AssistantUIMessage,
  type MessageMetadata,
  parseDataPart,
} from "@gerlines/assistant-contract";
import { create } from "zustand";
import { noteOpenChat, takeResumedChat } from "../return-mark.ts";
import { useScreenActions } from "../screen/store.ts";
import { actionKey, questionText } from "./answer.ts";
import {
  type Conversation,
  type HistoryStorage,
  readHistory,
  titleOf,
  withConversation,
  writeHistory,
} from "./history.ts";
import { createTransport } from "./transport.ts";

export type AssistantChat = Chat<AssistantUIMessage>;

interface ConversationState {
  readonly chat: AssistantChat;
  readonly earlier: readonly Conversation[];
  start(): void;
  open(id: string): void;
  keep(id: string, messages: readonly AssistantUIMessage[]): void;
  remove(id: string): void;
  clear(): void;
}

function browserStorage(): HistoryStorage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/** A chat that outlives the panel: an answer keeps streaming, and its screen actions run, on the Explore side too. */
function createChat(
  id: string,
  messages: readonly AssistantUIMessage[],
  onFinish: (messages: readonly AssistantUIMessage[]) => void,
): AssistantChat {
  const chat: AssistantChat = new Chat<AssistantUIMessage>({
    id,
    messages: messages.slice(),
    transport: createTransport(),
    onData: (part) => {
      const action = parseDataPart(part, "action");
      const answer = chat.lastMessage;
      const partId = "id" in part ? part.id : undefined;
      if (!action?.apply || answer?.role !== "assistant" || partId === undefined) return;
      useScreenActions.getState().apply(actionKey(answer.id, partId), action.action);
    },
    onFinish: (event) => onFinish(event.messages),
  });
  return chat;
}

export const useConversations = create<ConversationState>()((set, get) => {
  const removed = new Set<string>();
  const chatOf = (id: string, messages: readonly AssistantUIMessage[] = []) =>
    createChat(id, messages, (held) => get().keep(id, held));
  const replace = (chat: AssistantChat) => {
    void get().chat.stop();
    set({ chat });
  };
  const earlier = readHistory(browserStorage());
  const resumed = takeResumedChat();
  const back = earlier.find((conversation) => conversation.id === resumed);
  return {
    chat: back ? chatOf(back.id, back.messages) : chatOf(crypto.randomUUID()),
    earlier,
    start: () => {
      if (get().chat.messages.length > 0) replace(chatOf(crypto.randomUUID()));
    },
    open: (id) => {
      const found = get().earlier.find((conversation) => conversation.id === id);
      if (found && get().chat.id !== id) replace(chatOf(id, found.messages));
    },
    keep: (id, messages) => {
      const first = messages.find((message) => message.role === "user");
      if (first === undefined || removed.has(id)) return;
      const next = {
        id,
        title: titleOf(questionText(first)),
        updatedAt: Date.now(),
        messages: messages.slice(),
      };
      set({ earlier: writeHistory(withConversation(get().earlier, next), browserStorage()) });
    },
    remove: (id) => {
      removed.add(id);
      const rest = get().earlier.filter((conversation) => conversation.id !== id);
      set({ earlier: writeHistory(rest, browserStorage()) });
      if (get().chat.id === id) replace(chatOf(crypto.randomUUID()));
    },
    clear: () => {
      for (const { id } of get().earlier) removed.add(id);
      removed.add(get().chat.id);
      set({ earlier: writeHistory([], browserStorage()) });
      replace(chatOf(crypto.randomUUID()));
    },
  };
});

noteOpenChat(useConversations.getState().chat.id);
useConversations.subscribe((state) => noteOpenChat(state.chat.id));

/** Sends a question; one chosen from a list carries its id, so the recorded answer is found, also on a repeat. */
export function ask(chat: AssistantChat, text: string, questionId: string | null = null): void {
  if (chat.status === "submitted" || chat.status === "streaming") return;
  void chat.sendMessage({
    text,
    ...(questionId === null ? {} : { metadata: { questionId } as unknown as MessageMetadata }),
  });
}
