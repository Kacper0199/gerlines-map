import { type BoardCopy, useBoardCopy } from "@gerlines/i18n/board";
import { useFormatters } from "@gerlines/i18n/react";
import type { StationBoard } from "@gerlines/schema/station-board";
import { Button, Skeleton, SkeletonRows, StateMessage } from "@gerlines/ui";
import type { BoardFailure } from "./board-client.ts";
import { isFiltering } from "./model.ts";
import { SourceNote } from "./SourceNote.tsx";
import { useBoardStore } from "./store.ts";
import { TimeUnknown } from "./TimeUnknown.tsx";
import type { BoardView as BoardData } from "./use-board.ts";

function failureText(failure: BoardFailure, copy: BoardCopy): string {
  if (failure === "no-timetable") return copy.failedDay;
  if (failure === "not-configured") return copy.failedConfig;
  return failure === "not-found" ? copy.failedStation : copy.failed;
}

const ROW_PX = 51;

function LoadingRows() {
  const copy = useBoardCopy();
  return (
    <div className="flex flex-col gap-3 pt-1">
      <Skeleton className="h-[116px] rounded-2xl" />
      <SkeletonRows rows={8} rowHeight={ROW_PX} label={copy.loading} className="gap-0" />
    </div>
  );
}

/** What stands in the board's place until its first answer, or when there is none. */
export function BoardMissing({ data, timeUnknown }: { data: BoardData; timeUnknown: boolean }) {
  const copy = useBoardCopy();
  if (timeUnknown) return <TimeUnknown />;
  if (data.failure === null) return <LoadingRows />;
  return (
    <StateMessage
      kind="error"
      title={copy.failedTitle}
      description={failureText(data.failure, copy)}
      action={
        <Button variant="secondary" onClick={data.retry}>
          {copy.retry}
        </Button>
      }
    />
  );
}

export function BoardEmpty({ until }: { until: string }) {
  const copy = useBoardCopy();
  const filtering = useBoardStore((state) => isFiltering(state.filter));
  const clearFilter = useBoardStore((state) => state.clearFilter);
  return (
    <StateMessage
      kind="empty"
      title={filtering ? copy.emptyFilter(until) : copy.empty(until)}
      action={
        filtering ? (
          <Button variant="secondary" onClick={clearFilter}>
            {copy.filterClear}
          </Button>
        ) : undefined
      }
    />
  );
}

function RealtimeNote({ board, failed }: { board: StationBoard; failed: boolean }) {
  const copy = useBoardCopy();
  const { clock } = useFormatters();
  const { state, knownAt } = board.realtime;
  const text =
    knownAt === null
      ? copy.noLive
      : state === "stale"
        ? copy.staleFrom(clock(Date.parse(knownAt)))
        : copy.liveFrom(clock(Date.parse(knownAt)));
  return (
    <p role="status" className="type-caption m-0 text-ink-muted">
      {failed ? copy.updateFailed : text}
    </p>
  );
}

export function BoardFoot({ data, full }: { data: BoardData; full: boolean }) {
  const copy = useBoardCopy();
  const { board } = data;
  if (board === null) return null;
  return (
    <footer className="flex flex-col gap-1.5 border-hairline border-t pt-3">
      {full ? <p className="type-caption m-0 text-ink">{copy.spanEnd}</p> : null}
      {board.unnamedAdded ? (
        <p className="type-caption m-0 text-ink-muted">{copy.unnamed(board.unnamedAdded)}</p>
      ) : null}
      <RealtimeNote board={board} failed={data.failure !== null} />
      <SourceNote
        label={copy.sources}
        sources={(board.sources ?? []).map(({ id, role, attribution, link, licence }) => ({
          key: `${id}:${role}`,
          text: attribution,
          link,
          licence: licence.id,
        }))}
      />
    </footer>
  );
}
