import type { AssistantUIMessage } from "@gerlines/assistant-contract";
import { useAssistantCopy } from "@gerlines/i18n/assistant";
import { useFormatters } from "@gerlines/i18n/react";
import { IconButton, InfoTip } from "@gerlines/ui";
import { CheckIcon, CopyIcon, RetryIcon } from "@gerlines/ui/icons";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useShownTime } from "../../layers/shown-time.ts";
import { berlinDay } from "../../stats/periods.ts";
import { type AnswerView, answerView, copyText } from "../chat/answer.ts";
import { useReveal } from "../chat/reveal.ts";
import { ActionTrace } from "./ActionTrace.tsx";
import { AnswerChart } from "./AnswerChart.tsx";
import { AnswerTable } from "./AnswerTable.tsx";
import { AnswerText } from "./AnswerText.tsx";
import { ObjectChip } from "./ObjectChip.tsx";
import { QuestionPills } from "./QuestionPills.tsx";
import { SourceList } from "./SourceList.tsx";
import { StatementQuote } from "./StatementQuote.tsx";
import { StepTrace } from "./StepTrace.tsx";

const COPIED_MS = 1600;
/** The service's reply to a question it has no prepared answer for, worded by the panel in its own short words. */
const RECORDED_ONLY = "recorded_only";
const MINUTE_MS = 60_000;

function Enter({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col gap-4 transition-opacity duration-(--gl-duration-panel) starting:opacity-0">
      {children}
    </div>
  );
}

function CopyButton({ view }: { view: AnswerView }) {
  const copy = useAssistantCopy();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const onClick = async () => {
    try {
      await navigator.clipboard.writeText(copyText(view));
    } catch {
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_MS);
  };
  return (
    <>
      <IconButton label={copy.copy} tooltip onClick={() => void onClick()}>
        {copied ? <CheckIcon size={18} /> : <CopyIcon size={18} />}
      </IconButton>
      <span role="status" className="sr-only">
        {copied ? copy.copied : ""}
      </span>
    </>
  );
}

/**
 * How a recorded answer stands to the instant the map shows: of another day, from later that day, or before it. Before
 * the map has an instant the recording names its own day.
 */
export function recordingAge(at: number, shownMs: number | null): "other-day" | "later" | "held" {
  if (shownMs === null || berlinDay(at) !== berlinDay(shownMs)) return "other-day";
  return at >= shownMs + MINUTE_MS ? "later" : "held";
}

/** When a recorded answer was made, above its text, so nobody reads its figures as those of the map. */
function Recording({ message }: { message: AssistantUIMessage }) {
  const copy = useAssistantCopy();
  const format = useFormatters();
  const shown = useShownTime(MINUTE_MS);
  const { metadata } = message;
  if (metadata?.mode !== "recorded") return null;
  if (!metadata.at) return <p className="type-caption m-0 text-ink-muted">{copy.recorded}</p>;
  const at = Date.parse(metadata.at);
  const age = recordingAge(at, shown);
  const day = `${format.day(at)}, ${format.clock(at)}`;
  const words = {
    "other-day": () => copy.otherDay(day),
    later: () => copy.recordedLater(format.clock(at), format.clock(shown ?? at)),
    held: () => copy.recordedAt(format.clock(at)),
  }[age];
  if (age === "other-day") {
    return (
      <p data-slot="chat-recording" data-age={age} className="type-label m-0 text-ink">
        {words()}
      </p>
    );
  }
  return (
    <p
      data-slot="chat-recording"
      data-age={age}
      className="type-caption m-0 flex items-center gap-1 text-ink-muted"
    >
      {copy.recordedAt(format.clock(at))}
      {age === "later" ? (
        <InfoTip label={copy.aboutAnswers} align="start">
          {words()}
        </InfoTip>
      ) : null}
    </p>
  );
}

/** The objects of an answer that stand nowhere in its text, such as the statistics a figure came from. */
function Unplaced({ view, chips }: { view: AnswerView; chips: string }) {
  const copy = useAssistantCopy();
  const objects = view.objects.filter((object) => object.at === null);
  if (objects.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[14px] leading-[1.6]">
      <span className="text-[12px] text-ink-muted">{copy.objects.inAnswer}</span>
      {objects.map((object) => (
        <ObjectChip key={object.id} object={object} chip={`${chips}:${object.id}`} />
      ))}
    </div>
  );
}

function Extras({
  view,
  chips,
  onRegenerate,
}: {
  view: AnswerView;
  chips: string;
  onRegenerate: (() => void) | null;
}) {
  const copy = useAssistantCopy();
  return (
    <div className="flex flex-col gap-2">
      <Unplaced view={view} chips={chips} />
      {view.sources ? <SourceList sources={view.sources} chip={`${chips}:sources`} /> : null}
      <div
        data-slot="chat-answer-actions"
        className="-ml-2.5 flex items-center text-ink-muted opacity-55 transition-opacity duration-150 group-focus-within/turn:opacity-100 group-hover/turn:opacity-100 group-data-newest/turn:opacity-100"
      >
        <CopyButton view={view} />
        {onRegenerate ? (
          <IconButton label={copy.again} tooltip onClick={onRegenerate}>
            <RetryIcon size={18} />
          </IconButton>
        ) : null}
      </div>
    </div>
  );
}

/** How the answer was worked out and, for a recorded one, when it was recorded. */
function AnswerHead({
  message,
  view,
  working,
}: {
  message: AssistantUIMessage;
  view: AnswerView;
  working: boolean;
}) {
  const recorded = message.metadata?.mode === "recorded";
  return (
    <>
      <StepTrace
        steps={view.steps}
        working={working}
        totalMs={recorded ? null : (message.metadata?.timing?.totalMs ?? null)}
      />
      <Recording message={message} />
    </>
  );
}

/** One answer: the line of work, the text as it is written, then tables, charts, screen actions, sources and follow-ups. */
export function Answer({
  message,
  streaming,
  recordedIds,
  onAsk,
  onRegenerate,
}: {
  message: AssistantUIMessage;
  streaming: boolean;
  /** The questions with a recorded answer in this language when the service answers no other; null when it takes any. */
  recordedIds: ReadonlySet<string> | null;
  onAsk: ((text: string, questionId: string | null) => void) | null;
  onRegenerate: (() => void) | null;
}) {
  const copy = useAssistantCopy();
  const view = answerView(message);
  const reveal = useReveal(view.text, streaming);
  const written = reveal.text.length === view.text.length;
  const followups = view.followups.filter(
    (item) => recordedIds === null || recordedIds.has(item.questionId ?? ""),
  );
  const unanswered = view.notices.some((notice) => notice.kind === RECORDED_ONLY);
  const noAnswer = `${copy.recordedNoAnswer} ${copy.recordedLimit}`;
  return (
    <div lang={message.metadata?.language} data-slot="chat-answer" className="flex flex-col gap-3">
      <span className="sr-only">{copy.assistant}: </span>
      {unanswered ? null : <AnswerHead message={message} view={view} working={streaming} />}
      {reveal.text === "" ? null : (
        <AnswerText
          text={reveal.text}
          facts={view.facts}
          objects={view.objects}
          chips={message.id}
          steps={view.steps}
          writing={streaming && !reveal.settled}
        />
      )}
      {view.notices.map((notice) => (
        <p key={notice.kind} data-notice={notice.kind} className="type-body m-0 text-pretty">
          {notice.kind === RECORDED_ONLY ? noAnswer : notice.text}
        </p>
      ))}
      {written && (view.blocks.length > 0 || view.actions.length > 0) ? (
        <Enter>
          {view.actions.length === 0 ? null : (
            <div className="flex flex-wrap gap-2">
              {view.actions.map((action) => (
                <ActionTrace key={action.key} offered={action} />
              ))}
            </div>
          )}
          {view.blocks.map((block) =>
            block.kind === "table" ? (
              <AnswerTable key={block.id} table={block.data} />
            ) : (
              <AnswerChart key={block.id} chart={block.data} />
            ),
          )}
        </Enter>
      ) : null}
      {reveal.settled ? (
        <Enter>
          {view.statements.map((statement) => (
            <StatementQuote key={statement.call} statement={statement} />
          ))}
          {view.complete ? null : <p className="type-caption m-0 text-ink-muted">{copy.stopped}</p>}
          <Extras view={view} chips={message.id} onRegenerate={onRegenerate} />
          {onAsk ? (
            <QuestionPills
              label={copy.followups}
              rows
              items={followups.map((item) => ({ key: item.text, text: item.text }))}
              onAsk={(index) => {
                const item = followups[index];
                if (item) onAsk(item.text, item.questionId);
              }}
            />
          ) : null}
        </Enter>
      ) : null}
    </div>
  );
}
