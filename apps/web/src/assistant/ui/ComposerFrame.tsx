import { assistantLocaleFor } from "@gerlines/assistant-contract";
import { useAssistantCopy } from "@gerlines/i18n/assistant";
import { useLocale } from "@gerlines/i18n/react";
import { IconButton } from "@gerlines/ui";
import { SendIcon, StopIcon } from "@gerlines/ui/icons";
import { Fragment, type ReactNode } from "react";

/** Each sentence kept whole on its line where it fits, so a two sentence line breaks between them. */
function Sentences({ text }: { text: string }) {
  return text.split(/(?<=[.!?]) /).map((sentence, index) => (
    <Fragment key={sentence}>
      {index > 0 ? " " : null}
      <span className="inline-block">{sentence}</span>
    </Fragment>
  ));
}

/** The question field's frame: the field, one round button that sends or stops, and the standing caution below. */
export function ComposerFrame({
  busy,
  canSend,
  message,
  popup,
  children,
  onSend,
  onStop,
}: {
  busy: boolean;
  canSend: boolean;
  message: string | null;
  popup?: ReactNode;
  children: ReactNode;
  onSend: () => void;
  onStop: () => void;
}) {
  const copy = useAssistantCopy();
  const locale = useLocale();
  const caution =
    assistantLocaleFor(locale) === locale
      ? copy.disclaimer
      : `${copy.answersInEnglish} ${copy.disclaimer}`;
  return (
    <form
      className="relative flex shrink-0 flex-col gap-2 px-4 pt-1 pb-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSend && !busy) onSend();
      }}
    >
      {popup}
      <div className="flex items-end gap-1 rounded-[22px] border border-hairline-strong/60 bg-surface p-1.5 pl-4 shadow-control transition-[border-color,box-shadow] duration-150 focus-within:border-ink has-[:disabled]:shadow-none">
        {children}
        {busy ? (
          <IconButton key="stop" label={copy.stop} variant="solid" type="button" onClick={onStop}>
            <StopIcon weight="fill" size={16} />
          </IconButton>
        ) : (
          <IconButton
            key="send"
            label={copy.send}
            variant={canSend ? "solid" : "secondary"}
            type="submit"
            aria-disabled={!canSend}
          >
            <SendIcon weight="bold" size={18} />
          </IconButton>
        )}
      </div>
      <p
        data-slot="chat-caution"
        className="type-caption in-data-[detent=peek]:hidden m-0 text-balance text-center text-ink-muted"
      >
        {message === null ? (
          <Sentences text={caution} />
        ) : (
          <span className="text-ink">{message}</span>
        )}
      </p>
    </form>
  );
}
