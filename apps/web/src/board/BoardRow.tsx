import { type BoardCopy, useBoardCopy } from "@gerlines/i18n/board";
import { useCopy, useFormatters, useLocale } from "@gerlines/i18n/react";
import type { BoardDirection, StationBoardRow } from "@gerlines/schema/station-board";
import { CategoryMark, ClockText, cn } from "@gerlines/ui";
import { memo } from "react";
import { apiTrainTitle } from "../components/train/bare-name.ts";
import { usePlaceStore } from "../state/place-store.ts";
import {
  endName,
  faceTimesOf,
  markOf,
  platformOf,
  statusOf,
  viaHighlights,
  viaOf,
  withoutOwnTown,
} from "./model.ts";
import { RowNotes } from "./RowNotes.tsx";
import { rowNotes } from "./row-notes.ts";
import { expectedTone, PlatformChip, StatusPill } from "./StatusPill.tsx";
import { ViaStops } from "./ViaStops.tsx";

const VIA_MAX = 4;

export function TrainTag({ row, className }: { row: StationBoardRow; className?: string }) {
  const mark = markOf(row);
  const { train } = useCopy();
  return (
    <span
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1 rounded-md bg-raised px-1.5 font-semibold text-[12px] text-ink leading-none",
        className,
      )}
    >
      {mark === null ? null : <CategoryMark category={mark} size={9} />}
      {apiTrainTitle(row.train, train)}
    </span>
  );
}

/** The planned time big, so the board reads sorted; the expected one under it in the tone of its delay class. */
function RowTime({ row, copy }: { row: StationBoardRow; copy: BoardCopy }) {
  const { clock } = useFormatters();
  const { planned, expected } = faceTimesOf(row);
  const cancelled = row.state === "cancelled";
  return (
    <span className="flex flex-col gap-1">
      <span
        className={cn(
          "num font-semibold text-[17px] leading-none",
          cancelled && "text-ink-muted line-through decoration-1",
        )}
      >
        {expected === null ? null : <span className="sr-only">{copy.planned} </span>}
        <ClockText text={clock(planned)} />
      </span>
      {expected === null ? null : (
        <span
          data-slot="board-expected"
          className={cn("num font-semibold text-[12px] leading-none", expectedTone(row))}
        >
          <span className="sr-only">{copy.expected} </span>
          <ClockText text={clock(expected)} />
        </span>
      )}
    </span>
  );
}

export interface BoardRowProps {
  readonly row: StationBoardRow;
  readonly direction: BoardDirection;
  /** The train has been here already: the row steps back. */
  readonly gone: boolean;
  /** Some row of the list has a platform: every row keeps the column, a missing one marked as missing. */
  readonly platforms: boolean;
  readonly onOpen: (row: StationBoardRow) => void;
}

const ROW =
  "grid w-full grid-cols-[52px_minmax(0,1fr)_auto] grid-rows-[auto_auto] items-center gap-x-3 gap-y-0.5 rounded-lg px-2 py-[5px] text-left max-sm:py-2";

/** One train of the board. The row is a button that opens the train; without an id it is plain text. */
export const BoardRow = memo(function BoardRow({
  row,
  direction,
  gone,
  platforms,
  onOpen,
}: BoardRowProps) {
  const copy = useBoardCopy();
  const platform = platformOf(row);
  const station = usePlaceStore((state) => state.station?.name ?? "");
  const stops = withoutOwnTown(viaHighlights(viaOf(row), VIA_MAX), station);
  const cancelled = row.state === "cancelled";
  const locale = useLocale();
  const notes = rowNotes(row, direction, copy, locale);
  const body = (
    <>
      <span className="row-span-2 self-center">
        <RowTime row={row} copy={copy} />
      </span>
      <span
        lang={endName(row) === null ? undefined : "de"}
        className={cn(
          "wrap-break-word min-w-0 hyphens-auto font-semibold text-[15px] leading-[1.2]",
          cancelled && "text-ink-muted line-through decoration-1",
        )}
      >
        {endName(row) ?? copy.noEnd}
      </span>
      <span className="flex items-center justify-end gap-2">
        {platforms ? (
          <span data-slot="board-platform" className="flex min-w-12 justify-end">
            {platform === null ? (
              <span aria-hidden="true" className="text-ink-muted">
                –
              </span>
            ) : (
              <PlatformChip platform={platform} copy={copy} />
            )}
          </span>
        ) : null}
        <span className="flex min-w-[76px] justify-end">
          <StatusPill status={statusOf(row)} copy={copy} />
        </span>
      </span>
      <span
        data-slot="board-line"
        className="col-span-2 col-start-2 flex min-w-0 items-start gap-2 text-[12px] leading-5"
      >
        <TrainTag row={row} />
        {!platforms && platform !== null ? (
          <span data-slot="board-platform-inline" className="flex shrink-0">
            <PlatformChip platform={platform} copy={copy} inline />
          </span>
        ) : null}
        <ViaStops stops={stops} copy={copy} className="text-ink-muted" />
        <RowNotes
          row={row}
          notes={notes}
          copy={copy}
          slot="board-notes"
          className="max-w-[70%]"
          countClassName="h-5 text-[11px]"
        />
      </span>
    </>
  );
  return (
    <li
      data-row={row.key}
      className={cn(
        "border-hairline border-t [contain-intrinsic-size:auto_51px] [content-visibility:auto] first:border-t-0",
        gone && "text-ink-muted",
      )}
    >
      {row.train.tripInstanceId === null ? (
        <div className={ROW}>{body}</div>
      ) : (
        <button
          type="button"
          onClick={() => onOpen(row)}
          className={cn(
            ROW,
            "focus-ring press-row cursor-pointer hover:bg-raised-hover focus-visible:outline-offset-[-2px]!",
          )}
        >
          {body}
        </button>
      )}
    </li>
  );
});
