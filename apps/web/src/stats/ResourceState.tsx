import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { Button, Skeleton, StateMessage } from "@gerlines/ui";
import { RetryIcon } from "@gerlines/ui/icons";
import type { StatsFailed } from "./stats-client.ts";
import { useCooldown } from "./use-cooldown.ts";

export function ResourceLoading({ className = "h-40" }: { className?: string }) {
  const { outlook } = useOutlookCopy();
  return (
    <div role="status">
      <span className="sr-only">{outlook.loading}</span>
      <Skeleton className={`${className} w-full rounded-2xl`} />
    </div>
  );
}

/** Try again, held for the seconds a limited answer asked for. */
export function RetryButton({
  waiting,
  retry,
  label,
  waitLabel,
}: {
  waiting: number;
  retry: () => void;
  label: string;
  waitLabel: (seconds: number) => string;
}) {
  return (
    <Button variant="secondary" disabled={waiting > 0} onClick={retry}>
      <RetryIcon aria-hidden="true" />
      {waiting > 0 ? waitLabel(waiting) : label}
    </Button>
  );
}

/** A failed read: a server without the files is a calm empty state without a retry, everything else can be asked again. */
export function ResourceFailed({ failure, retry }: { failure: StatsFailed; retry: () => void }) {
  const { outlook, stats } = useOutlookCopy();
  const waiting = useCooldown(failure.retryAfterS, failure);
  if (failure.kind === "not-configured") {
    return <StateMessage kind="empty" title={outlook.errors[failure.kind]} className="py-4" />;
  }
  return (
    <StateMessage
      kind="error"
      title={stats.ui.failedTitle}
      description={outlook.errors[failure.kind]}
      className="py-6"
      action={
        <RetryButton
          waiting={waiting}
          retry={retry}
          label={outlook.retry}
          waitLabel={stats.retryIn}
        />
      }
    />
  );
}
