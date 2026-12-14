import { useAssistantCopy } from "@gerlines/i18n/assistant";
import { Button, cn } from "@gerlines/ui";
import { InfoIcon } from "@gerlines/ui/icons";

/** Why the assistant takes no question now, in one quiet line with the way to ask again. */
export function OfflineLine({
  text,
  onRetry,
  className,
}: {
  text: string;
  onRetry: () => void;
  className?: string;
}) {
  const copy = useAssistantCopy();
  return (
    <div
      role="status"
      data-slot="chat-offline"
      className={cn(
        "flex min-h-target items-center gap-2 rounded-2xl bg-platter py-1 pr-1 pl-3",
        className,
      )}
    >
      <InfoIcon size={16} aria-hidden="true" className="block shrink-0 text-ink-muted" />
      <p className="type-body m-0 min-w-0 flex-1 text-pretty">
        {text}
        <span className="sr-only">. {copy.unreachableBody}</span>
      </p>
      <Button variant="quiet" onClick={onRetry}>
        {copy.retry}
      </Button>
    </div>
  );
}
