import type { AssistantUIMessage } from "@gerlines/assistant-contract";
import { useAssistantCopy } from "@gerlines/i18n/assistant";
import { cn, IconButton } from "@gerlines/ui";
import { ChevronDownIcon } from "@gerlines/ui/icons";
import type { ChatStatus } from "ai";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { questionText } from "../chat/answer.ts";
import { Answer } from "./Answer.tsx";
import { Failure } from "./Failure.tsx";
import { StepTrace } from "./StepTrace.tsx";

interface Turn {
  readonly question: AssistantUIMessage;
  readonly answer: AssistantUIMessage | null;
}

export function turnsOf(messages: readonly AssistantUIMessage[]): Turn[] {
  const turns: Turn[] = [];
  for (const message of messages) {
    if (message.role === "user") turns.push({ question: message, answer: null });
    else {
      const open = turns.pop();
      if (open) turns.push({ ...open, answer: message });
    }
  }
  return turns;
}

function isBusy(status: ChatStatus): boolean {
  return status === "submitted" || status === "streaming";
}

/** The latest button shows only when more than this is left below the view; less is one short scroll. */
const FAR_END_PX = 120;

/**
 * Keeps the newest question at the top of the view while its answer grows below it, so nothing moves under the
 * reader's eyes, and says whether the end of the answer is out of sight.
 */
function useTurnScroll(newestId: string | undefined) {
  const scroller = useRef<HTMLDivElement>(null);
  const newest = useRef<HTMLElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  const [endHidden, setEndHidden] = useState(false);

  useLayoutEffect(() => {
    scroller.current?.scrollTo({
      top: newest.current?.offsetTop ?? 0,
      behavior: mounted.current ? "auto" : "instant",
    });
    mounted.current = true;
  }, [newestId]);

  useEffect(() => {
    const mark = end.current;
    if (!mark || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) =>
        setEndHidden(
          entry !== undefined &&
            !entry.isIntersecting &&
            entry.boundingClientRect.top > (entry.rootBounds?.bottom ?? 0),
        ),
      { root: scroller.current, rootMargin: `0px 0px ${FAR_END_PX}px 0px` },
    );
    observer.observe(mark);
    return () => observer.disconnect();
  }, [newestId]);

  return { scroller, newest, end, endHidden };
}

function Question({ message }: { message: AssistantUIMessage }) {
  const copy = useAssistantCopy();
  return (
    <div className="flex justify-end pl-10">
      <h3 className="type-body m-0 max-w-full whitespace-pre-wrap break-words rounded-[20px] rounded-br-md bg-raised px-4 py-2.5">
        <span className="sr-only">{copy.you}: </span>
        {questionText(message)}
      </h3>
    </div>
  );
}

interface Newest {
  readonly ref: RefObject<HTMLElement | null>;
  readonly end: RefObject<HTMLDivElement | null>;
  readonly status: ChatStatus;
  readonly error: Error | undefined;
  readonly onAsk: ((text: string, questionId: string | null) => void) | null;
  readonly onRegenerate: () => void;
}

function TurnAnswer({
  answer,
  recordedIds,
  newest,
}: {
  answer: AssistantUIMessage;
  recordedIds: ReadonlySet<string> | null;
  newest: Newest | undefined;
}) {
  const busy = newest !== undefined && isBusy(newest.status);
  const onAsk = busy ? null : (newest?.onAsk ?? null);
  return (
    <Answer
      key={answer.id}
      message={answer}
      streaming={busy}
      recordedIds={recordedIds}
      onAsk={onAsk}
      onRegenerate={onAsk === null ? null : (newest?.onRegenerate ?? null)}
    />
  );
}

/** A question with its answer; the newest one is at least as tall as the view, so its question can stand at the top. */
function TurnView({
  turn,
  recordedIds,
  newest,
}: {
  turn: Turn;
  recordedIds: ReadonlySet<string> | null;
  newest?: Newest;
}) {
  return (
    <article
      ref={newest?.ref}
      data-slot="chat-turn"
      data-newest={newest ? "" : undefined}
      className={cn("group/turn flex flex-col gap-4 pt-2 pb-8", newest && "min-h-[100cqh]")}
    >
      <Question message={turn.question} />
      {turn.answer ? (
        <TurnAnswer answer={turn.answer} recordedIds={recordedIds} newest={newest} />
      ) : null}
      {newest && !turn.answer && newest.status === "submitted" ? (
        <StepTrace steps={[]} working totalMs={null} />
      ) : null}
      {newest?.error && !isBusy(newest.status) ? (
        <Failure error={newest.error} onRetry={newest.onRegenerate} />
      ) : null}
      {newest ? <div ref={newest.end} aria-hidden="true" /> : null}
    </article>
  );
}

export function ConversationView({
  messages,
  status,
  error,
  recordedIds,
  onAsk,
  onRegenerate,
}: {
  messages: readonly AssistantUIMessage[];
  status: ChatStatus;
  error: Error | undefined;
  recordedIds: ReadonlySet<string> | null;
  onAsk: ((text: string, questionId: string | null) => void) | null;
  onRegenerate: () => void;
}) {
  const copy = useAssistantCopy();
  const turns = turnsOf(messages);
  const busy = isBusy(status);
  const newestTurn = turns.at(-1);
  const { scroller, newest, end, endHidden } = useTurnScroll(newestTurn?.question.id);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* biome-ignore lint/a11y/useSemanticElements: a named scroll region inside the panel */}
      <div
        ref={scroller}
        role="region"
        aria-label={copy.messages}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll area needs the keyboard (axe scrollable-region-focusable)
        tabIndex={0}
        data-slot="chat-scroller"
        data-sheet-scroll=""
        className="in-data-[detent=peek]:invisible relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-14 outline-offset-[-2px]! [container-type:size] [overflow-anchor:none] motion-safe:scroll-smooth"
      >
        {turns.map((turn, index) =>
          index < turns.length - 1 ? (
            <TurnView key={turn.question.id} turn={turn} recordedIds={recordedIds} />
          ) : (
            <TurnView
              key={turn.question.id}
              turn={turn}
              recordedIds={recordedIds}
              newest={{ ref: newest, end, status, error, onAsk, onRegenerate }}
            />
          ),
        )}
      </div>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-linear-to-t from-(--gl-panel-bg) to-transparent in-data-[detent=peek]:hidden"
      />
      <p role="status" className="sr-only">
        {busy ? copy.working : newestTurn?.answer && !error ? copy.ready : ""}
      </p>
      <IconButton
        label={copy.latest}
        variant="secondary"
        inert={!endHidden}
        onClick={() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight })}
        className={cn(
          "absolute bottom-3 left-1/2 -translate-x-1/2 in-data-[detent=half]:hidden in-data-[detent=peek]:hidden border-edge bg-surface shadow-control transition-[opacity,translate] duration-150 ease-(--gl-ease-out) hover:bg-raised",
          endHidden
            ? "opacity-100"
            : "pointer-events-none translate-y-2 opacity-0 motion-reduce:translate-y-0",
        )}
      >
        <ChevronDownIcon size={20} />
      </IconButton>
    </div>
  );
}
