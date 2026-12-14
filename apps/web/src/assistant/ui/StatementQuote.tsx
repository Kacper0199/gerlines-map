import { useAssistantCopy } from "@gerlines/i18n/assistant";
import type { Statement } from "../chat/answer.ts";

/** What may be said about a forecast, quoted from the model registry in its own English words, with where it stands. */
export function StatementQuote({ statement }: { statement: Statement }) {
  const copy = useAssistantCopy();
  return (
    <figure
      data-slot="chat-statement"
      className="m-0 flex flex-col gap-1.5 border-hairline-strong border-l-2 pl-3"
    >
      <blockquote
        lang="en"
        className="type-label m-0 text-pretty font-normal text-ink-muted leading-normal"
      >
        {statement.text}
      </blockquote>
      <figcaption className="type-caption text-ink-muted">{copy.statementSource}</figcaption>
    </figure>
  );
}
