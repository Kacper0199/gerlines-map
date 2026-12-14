import { useAssistantCopy } from "@gerlines/i18n/assistant";
import { IconButton } from "@gerlines/ui";
import { ArrowLeftIcon, ConversationsIcon, NewChatIcon } from "@gerlines/ui/icons";
import { useConversations } from "../chat/conversations.ts";

export function Header({
  hidden = false,
  title,
  history,
  onHistory,
  onNew,
}: {
  /** The first question of the conversation shown, null before one is asked. */
  title: string | null;
  /** While an object is open over the conversation, its own header takes this row. */
  hidden?: boolean;
  history: boolean;
  onHistory: () => void;
  onNew: () => void;
}) {
  const copy = useAssistantCopy();
  const start = useConversations((state) => state.start);
  if (hidden) return null;
  return (
    <div
      data-slot="chat-header"
      className="flex in-data-[detent=peek]:hidden min-h-14 shrink-0 items-center gap-1 px-3 pt-2 pb-1"
    >
      {history ? (
        <IconButton label={copy.historyBack} variant="secondary" onClick={onHistory}>
          <ArrowLeftIcon size={20} />
        </IconButton>
      ) : null}
      <h2
        className={
          history
            ? "type-title m-0 min-w-0 flex-1 truncate pl-1"
            : "m-0 min-w-0 flex-1 text-balance wrap-break-word py-1 pl-1 font-semibold text-[15px] text-ink-muted leading-tight"
        }
      >
        {history ? copy.history : (title ?? copy.newTitle)}
      </h2>
      {history ? null : (
        <>
          <IconButton
            label={copy.history}
            variant="secondary"
            tooltip
            tooltipSide="bottom"
            onClick={onHistory}
          >
            <ConversationsIcon size={20} />
          </IconButton>
          <IconButton
            label={copy.new}
            variant="secondary"
            tooltip
            tooltipSide="bottom"
            disabled={title === null}
            onClick={() => {
              start();
              onNew();
              requestAnimationFrame(() =>
                document.querySelector<HTMLElement>("[data-slot=chat-field]")?.focus(),
              );
            }}
          >
            <NewChatIcon size={20} />
          </IconButton>
        </>
      )}
    </div>
  );
}
