import { useCopy } from "@gerlines/i18n/react";
import { Button, Notice, Skeleton } from "@gerlines/ui";
import { ErrorIcon, RetryIcon, SearchIcon, TrainIcon } from "@gerlines/ui/icons";
import type { ReactNode } from "react";

export function CardLoading({ closeSlot, peek }: { closeSlot: ReactNode; peek: boolean }) {
  const train = useCopy().train;
  return (
    <div aria-busy="true" className="flex flex-col gap-3 pb-4">
      <p role="status" className="sr-only">
        {train.loading}
      </p>
      <div className="flex min-h-target items-center justify-between px-4">
        <Skeleton className="h-4 w-28" />
        {closeSlot}
      </div>
      <div className="grid grid-cols-[1fr_auto] items-end gap-3 px-4">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-7 w-20" />
        <Skeleton className="col-span-2 h-5 w-56" />
      </div>
      <div className="grid grid-cols-[28px_1fr_auto] items-center gap-x-2 gap-y-4 px-4 pt-2">
        <Skeleton className="size-3.5 justify-self-center rounded-full" />
        <Skeleton className="h-4 w-24" />
        <span />
        <Skeleton className="size-5 justify-self-center rounded-full" />
        <div className="flex flex-col gap-2">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-5 w-36" />
        </div>
        <Skeleton className="h-9 w-24" />
      </div>
      {peek ? null : <Skeleton className="mx-4 mt-2 h-target" />}
    </div>
  );
}

export function CardMessage({
  closeSlot,
  kind,
  onRetry,
  onSearch,
}: {
  closeSlot: ReactNode;
  kind: "not-found" | "ended" | "error";
  onRetry?: () => void;
  /** The way on from a train that is not there: the search, where another one is found. */
  onSearch?: () => void;
}) {
  const copy = useCopy();
  const train = useCopy().train;
  return (
    <div className="flex flex-col gap-3 pb-4">
      <div className="flex min-h-target items-center justify-between px-4">
        <span className="type-label text-ink-muted">{copy.card.label}</span>
        {closeSlot}
      </div>
      <div className="flex flex-col items-start gap-3 px-4">
        {kind === "error" ? (
          <>
            <Notice tone="error" role="alert" icon={<ErrorIcon />} className="self-stretch">
              {train.loadError}
            </Notice>
            {onRetry ? (
              <Button variant="secondary" onClick={onRetry}>
                <RetryIcon aria-hidden="true" />
                {train.retry}
              </Button>
            ) : null}
          </>
        ) : (
          <>
            <Notice role="status" icon={<TrainIcon />} className="self-stretch">
              {kind === "ended" ? copy.card.ended : copy.notFound.train}
            </Notice>
            {onSearch ? (
              <Button variant="secondary" onClick={onSearch}>
                <SearchIcon aria-hidden="true" />
                {copy.search.label}
              </Button>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
