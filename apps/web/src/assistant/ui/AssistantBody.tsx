import { useChat } from "@ai-sdk/react";
import type { AssistantUIMessage, Capabilities } from "@gerlines/assistant-contract";
import { useAssistantCopy } from "@gerlines/i18n/assistant";
import { useLocale } from "@gerlines/i18n/react";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useAutoRetry } from "../../hooks/use-auto-retry.ts";
import { usePlaceStore } from "../../state/place-store.ts";
import { useAppStore } from "../../state/store.ts";
import { questionText } from "../chat/answer.ts";
import { useCapabilities } from "../chat/capabilities.ts";
import { ask, useConversations } from "../chat/conversations.ts";
import { titleOf } from "../chat/history.ts";
import { closeObject, useObjectView } from "../chat/object-view.ts";
import { askable, type MapSelection, picks, type Suggestion } from "../chat/suggestions.ts";
import { Composer } from "./Composer.tsx";
import { ComposerFrame } from "./ComposerFrame.tsx";
import { ConversationView } from "./Conversation.tsx";
import { Header } from "./Header.tsx";
import { HistoryView } from "./History.tsx";
import { Intro } from "./Intro.tsx";
import { ObjectLayer } from "./ObjectLayer.tsx";
import { OfflineLine } from "./OfflineLine.tsx";
import { recordedFor } from "./recorded-match.ts";

const THROTTLE_MS = 40;

function useMapSelection(): MapSelection {
  const train = useAppStore((state) => state.selectedId !== null);
  const station = usePlaceStore((state) => state.station !== null);
  if (train) return "train";
  return station ? "station" : null;
}

/** The field before the assistant can take a question: the same frame, disabled, so the panel never changes shape. */
function WaitingField() {
  const copy = useAssistantCopy();
  return (
    <ComposerFrame
      busy={false}
      canSend={false}
      message={null}
      onSend={() => undefined}
      onStop={() => undefined}
    >
      <input
        disabled
        data-slot="chat-field"
        aria-label={copy.composer}
        placeholder={copy.placeholder}
        className="min-h-target min-w-0 flex-1 border-0 bg-transparent text-[15px] text-ink outline-none placeholder:text-ink-muted disabled:cursor-default max-[640px]:text-[16px]"
      />
    </ComposerFrame>
  );
}

/**
 * The question field, one free text field in every mode. Without a model only prepared questions have an answer: a
 * typed question that asks one of them is sent with its id, any other gets the short reply that it has none.
 */
function QuestionField({
  capabilities,
  questions,
  busy,
  lastQuestion,
  onAsk,
  onStop,
}: {
  capabilities: Capabilities;
  questions: readonly Suggestion[];
  busy: boolean;
  lastQuestion: AssistantUIMessage | null;
  onAsk: (text: string, questionId?: string) => void;
  onStop: () => void;
}) {
  return (
    <Composer
      maxLength={capabilities.limits.questionMaxChars}
      busy={busy}
      lastQuestion={lastQuestion}
      onAsk={(text) =>
        capabilities.freeText ? onAsk(text) : onAsk(text, recordedFor(questions, text)?.id)
      }
      onStop={onStop}
    />
  );
}

/**
 * The questions that can be asked now, and what the intro offers: a few of them while a model answers any question;
 * none without a model, where the intro says instead that only prepared questions get an answer.
 */
function useQuestions(capabilities: Capabilities | null) {
  const copy = useAssistantCopy();
  const selection = useMapSelection();
  const recordedOnly = capabilities?.freeText === false;
  const questions = askable(capabilities?.suggestions ?? [], selection, recordedOnly);
  return {
    questions,
    recordedIds: recordedOnly ? new Set(questions.map(({ id }) => id)) : null,
    usable: capabilities !== null && capabilities.mode !== "off",
    intro: recordedOnly
      ? { questions: [], note: copy.recordedLimit }
      : { questions: picks(questions), note: capabilities?.note ?? null },
  };
}

/** Under the conversation: the line that says why no question can be asked, and the field in every state. */
function Footer({
  capabilities,
  availability,
  conversing,
  field,
}: {
  capabilities: Capabilities | null;
  availability: Availability;
  conversing: boolean;
  field: (capabilities: Capabilities) => ReactNode;
}) {
  return (
    <>
      {availability.kind === "offline" && conversing ? (
        <OfflineLine text={availability.text} onRetry={availability.retry} className="mx-3 mb-1" />
      ) : null}
      {capabilities ? field(capabilities) : <WaitingField />}
    </>
  );
}

/** Another conversation in the panel (a new one, one from the history) closes an object of the last one. */
function useCloseOnNewChat(chatId: string): void {
  const shownFor = useRef(chatId);
  useEffect(() => {
    if (shownFor.current === chatId) return;
    shownFor.current = chatId;
    closeObject();
  }, [chatId]);
}

export type Availability =
  | { readonly kind: "loading" }
  | { readonly kind: "offline"; readonly text: string; readonly retry: () => void }
  | { readonly kind: "ready" };

function Ready({
  capabilities,
  availability,
}: {
  capabilities: Capabilities | null;
  availability: Availability;
}) {
  const chat = useConversations((state) => state.chat);
  const { messages, status, error, stop, regenerate, clearError } = useChat({
    chat,
    throttle: THROTTLE_MS,
  });
  const [history, setHistory] = useState(false);
  const objectShown = useObjectView((state) => state.shown !== null);
  useCloseOnNewChat(chat.id);
  const first = messages.find((message) => message.role === "user");
  const busy = status === "submitted" || status === "streaming";
  const { questions, recordedIds, usable, intro } = useQuestions(capabilities);
  const onAsk = (text: string, questionId: string | null = null) => {
    if (useObjectView.getState().shown !== null) closeObject();
    clearError();
    ask(chat, text, questionId);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    if (useObjectView.getState().shown !== null) closeObject();
    else if (busy) void stop();
    else if (history) setHistory(false);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape anywhere in the panel stops the answer
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      <Header
        hidden={objectShown}
        title={first ? titleOf(questionText(first)) : null}
        history={history}
        onHistory={() => {
          closeObject();
          setHistory(!history);
        }}
        onNew={() => {
          closeObject();
          setHistory(false);
        }}
      />
      <ObjectLayer>
        {history ? (
          <HistoryView onChosen={() => setHistory(false)} />
        ) : messages.length === 0 ? (
          <Intro
            questions={intro.questions}
            note={intro.note}
            availability={availability}
            onAsk={(question) => onAsk(question.text, question.id)}
          />
        ) : (
          <ConversationView
            key={chat.id}
            messages={messages}
            status={status}
            error={error}
            recordedIds={recordedIds}
            onAsk={usable ? onAsk : null}
            onRegenerate={() => {
              clearError();
              void regenerate();
            }}
          />
        )}
      </ObjectLayer>
      {history ? null : (
        <Footer
          capabilities={usable ? capabilities : null}
          availability={availability}
          conversing={messages.length > 0}
          field={(ready) => (
            <QuestionField
              capabilities={ready}
              questions={questions}
              busy={busy}
              lastQuestion={messages.findLast((message) => message.role === "user") ?? null}
              onAsk={onAsk}
              onStop={() => void stop()}
            />
          )}
        />
      )}
    </div>
  );
}

export default function AssistantBody() {
  const copy = useAssistantCopy();
  const locale = useLocale();
  const state = useCapabilities((store) => store.state);
  const load = useCapabilities((store) => store.load);
  useEffect(() => {
    void load(locale);
  }, [load, locale]);
  const again = useCallback(() => void load(locale), [load, locale]);
  useAutoRetry(
    state.status === "error" ? { kind: "unavailable" } : null,
    state.status === "ready",
    again,
  );
  const data = state.status === "ready" ? state.data : null;
  const off =
    state.status === "error"
      ? copy.unreachableTitle
      : data?.mode === "off"
        ? data.offReason === "budget_spent"
          ? copy.offBudget
          : copy.offDisabled
        : null;
  const availability: Availability =
    off !== null
      ? { kind: "offline", text: off, retry: again }
      : data === null
        ? { kind: "loading" }
        : { kind: "ready" };
  return <Ready capabilities={data} availability={availability} />;
}
