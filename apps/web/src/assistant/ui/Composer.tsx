import type { AssistantUIMessage } from "@gerlines/assistant-contract";
import { useAssistantCopy } from "@gerlines/i18n/assistant";
import { type KeyboardEvent, useRef, useState } from "react";
import { questionText } from "../chat/answer.ts";
import { ComposerFrame } from "./ComposerFrame.tsx";

/**
 * The question field: it grows with the text up to eight lines. Enter sends, Shift and Enter start a new line, Arrow up
 * in an empty field brings the last question back, and the next question can be typed while an answer is written.
 */
export function Composer({
  maxLength,
  busy,
  lastQuestion,
  onAsk,
  onStop,
}: {
  maxLength: number;
  busy: boolean;
  lastQuestion: AssistantUIMessage | null;
  onAsk: (text: string) => void;
  onStop: () => void;
}) {
  const copy = useAssistantCopy();
  const [text, setText] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const question = text.trim();
  const over = question.length - maxLength;
  const canSend = question !== "" && over <= 0;

  const send = () => {
    if (!canSend || busy) return;
    onAsk(question);
    setText("");
    field.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send();
    }
    if (event.key === "ArrowUp" && text === "" && lastQuestion !== null) {
      event.preventDefault();
      setText(questionText(lastQuestion));
    }
  };

  return (
    <ComposerFrame
      busy={busy}
      canSend={canSend}
      message={over > 0 ? copy.tooLong(String(over)) : null}
      onSend={send}
      onStop={onStop}
    >
      <textarea
        ref={field}
        rows={1}
        value={text}
        data-slot="chat-field"
        aria-label={copy.composer}
        aria-invalid={over > 0 || undefined}
        placeholder={copy.placeholder}
        enterKeyHint="send"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        className="field-sizing-content max-h-48 min-h-target min-w-0 flex-1 resize-none self-center border-0 bg-transparent py-[9px] text-[15px] text-ink leading-[22px] outline-none placeholder:text-ink-muted max-[640px]:py-[11px] max-[640px]:text-[16px]"
      />
    </ComposerFrame>
  );
}
