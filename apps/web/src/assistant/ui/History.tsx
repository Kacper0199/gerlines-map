import { useAssistantCopy } from "@gerlines/i18n/assistant";
import { useFormatters } from "@gerlines/i18n/react";
import { Button, IconButton } from "@gerlines/ui";
import { CloseIcon } from "@gerlines/ui/icons";
import { useState } from "react";
import { useConversations } from "../chat/conversations.ts";
import { mapTimeOf } from "../chat/history.ts";

/** When the conversation's newest answer stood on the map, in the map's own time, as every time of this screen. */
function MapTime({ at }: { at: number | null }) {
  const format = useFormatters();
  if (at === null) return null;
  return (
    <span className="type-caption text-ink-muted">
      {format.clock(at)}, {format.day(at)}
    </span>
  );
}

export function HistoryView({ onChosen }: { onChosen: () => void }) {
  const copy = useAssistantCopy();
  const { earlier, open, remove, clear } = useConversations();
  const [sure, setSure] = useState(false);
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain px-3 pb-4">
      <p className="type-caption m-0 px-1 text-ink-muted">
        {earlier.length === 0 ? copy.historyEmpty : copy.historyNote}
      </p>
      <ul className="m-0 flex list-none flex-col p-0">
        {earlier.map((conversation) => (
          <li key={conversation.id} className="flex items-center gap-1">
            <button
              type="button"
              className="focus-ring flex min-h-13 min-w-0 flex-1 flex-col justify-center rounded-lg px-3 py-1.5 text-left transition-colors hover:bg-raised active:bg-raised-active"
              onClick={() => {
                open(conversation.id);
                onChosen();
              }}
            >
              <span className="type-body w-full truncate">{conversation.title}</span>
              <MapTime at={mapTimeOf(conversation)} />
            </button>
            <IconButton
              label={copy.historyDelete(conversation.title)}
              onClick={() => remove(conversation.id)}
            >
              <CloseIcon size={18} />
            </IconButton>
          </li>
        ))}
      </ul>
      {earlier.length === 0 ? null : (
        <Button
          variant={sure ? "solid" : "secondary"}
          className="self-start"
          onBlur={() => setSure(false)}
          onClick={() => {
            if (sure) clear();
            setSure(!sure);
          }}
        >
          {sure ? copy.historyClearSure : copy.historyClear}
        </Button>
      )}
    </div>
  );
}
