import { useAssistantCopy } from "@gerlines/i18n/assistant";
import { InfoTip, Skeleton, TextWithInfo } from "@gerlines/ui";
import type { Suggestion } from "../chat/suggestions.ts";
import type { Availability } from "./AssistantBody.tsx";
import { OfflineLine } from "./OfflineLine.tsx";
import { QuestionPills } from "./QuestionPills.tsx";

const ROW_WIDTHS = ["w-[70%]", "w-[85%]", "w-[60%]"] as const;

function RowSkeletons() {
  return (
    <div className="flex flex-col items-start gap-1" aria-hidden="true">
      <Skeleton className="mb-1 h-4 w-32" />
      {ROW_WIDTHS.map((width) => (
        <div key={width} className="flex h-target w-full items-center gap-2.5 px-2">
          <Skeleton className="size-4 rounded-full" />
          <Skeleton data-slot="chat-pill-skeleton" className={`h-4 ${width}`} />
        </div>
      ))}
    </div>
  );
}

export function Intro({
  questions,
  note,
  availability,
  onAsk,
}: {
  questions: readonly Suggestion[];
  note: string | null;
  availability: Availability;
  onAsk: (question: Suggestion) => void;
}) {
  const copy = useAssistantCopy();
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-4 pt-2 pb-4">
      <div className="flex flex-col gap-2">
        <h3 className="type-title m-0 text-balance">
          {note === null ? (
            copy.introTitle
          ) : (
            <TextWithInfo text={copy.introTitle}>
              <InfoTip label={copy.aboutAnswers} align="start" className="font-normal">
                {note}
              </InfoTip>
            </TextWithInfo>
          )}
        </h3>
        <p className="type-body in-data-[detent=half]:hidden m-0 text-pretty text-ink-muted">
          {copy.introBody}
        </p>
      </div>
      {availability.kind === "loading" ? (
        <RowSkeletons />
      ) : availability.kind === "offline" ? (
        <OfflineLine text={availability.text} onRetry={availability.retry} />
      ) : questions.length === 0 ? null : (
        <QuestionPills
          label={copy.suggestions}
          rows
          items={questions.map((question) => ({ key: question.id, text: question.text }))}
          onAsk={(index) => {
            const question = questions[index];
            if (question) onAsk(question);
          }}
        />
      )}
    </div>
  );
}
