import { useBoardCopy } from "@gerlines/i18n/board";
import { useFormatters } from "@gerlines/i18n/react";
import type { BoardDirection, StationBoardRow } from "@gerlines/schema/station-board";
import { Button, cn } from "@gerlines/ui";
import { ChevronDownIcon, ChevronUpIcon } from "@gerlines/ui/icons";
import { useCallback, useEffect, useRef } from "react";
import { useHoldPane } from "../components/shell/HeldSwap.tsx";
import type { StationSelection } from "../state/place-store.ts";
import { useTimeUnknownAt } from "../state/world-clock.ts";
import { BoardFilters } from "./BoardFilters.tsx";
import { BoardList, ColumnHead } from "./BoardList.tsx";
import { BoardEmpty, BoardFoot, BoardMissing } from "./BoardStates.tsx";
import { HourSummary } from "./HourSummary.tsx";
import { filterRows, HOUR_MS, isFiltering } from "./model.ts";
import { openTrainFromBoard } from "./open-train.ts";
import {
  ROWS_WITHOUT_SCROLLING,
  useHoldPlace,
  useLoadOnApproach,
  useReturnPlace,
} from "./scrolling.ts";
import { spanIsFull, useBoardStore } from "./store.ts";
import { useBoard } from "./use-board.ts";
import { useBoardClock } from "./use-board-clock.ts";

const STEP_MS = 30_000;
const LONG_STEP_MS = 120_000;
/** The phone's half sheet shows departures first: the picture of the hour and the controls come with the full height. */
const FOLDED_AT_HALF = "group-data-[detent=half]/phone-sheet:hidden";
/** The clock of the map moved by more than this at once: a jump, not the passing of time. */
const JUMP_MS = HOUR_MS / 2;

/** A jump of the map's clock (a playback seek) starts the board afresh at the new time. */
function useFreshAfterJump(at: number | null): void {
  const last = useRef(at);
  useEffect(() => {
    const before = last.current;
    last.current = at;
    if (at !== null && before !== null && Math.abs(at - before) > JUMP_MS) {
      useBoardStore.getState().resetSpan();
    }
  }, [at]);
}

/**
 * The departures or arrivals of the station as known at the instant the map shows: the hour ahead in one picture, the
 * filters, the trains with an hour more each time the end comes near, and what the rows rest on.
 */
export function BoardView({
  station,
  direction,
}: {
  station: StationSelection;
  direction: BoardDirection;
}) {
  const copy = useBoardCopy();
  const { clock } = useFormatters();
  const root = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const span = useBoardStore((state) => state.span);
  const filter = useBoardStore((state) => state.filter);
  const { showEarlier, showLater, resetSpan } = useBoardStore.getState();
  const at = useBoardClock(span.back + span.ahead > 3 ? LONG_STEP_MS : STEP_MS);
  useFreshAfterJump(at);
  const data = useBoard({ stationId: station.id, direction, at, span });
  const timeUnknown = useTimeUnknownAt(at);
  const { board } = data;
  useHoldPane(board !== null || data.failure !== null || timeUnknown);
  const all = board?.rows ?? [];
  const rows = filterRows(all, filter);
  const full = spanIsFull(span);
  const settled = board !== null && data.span?.ahead === span.ahead && !data.loading;
  useLoadOnApproach(
    end,
    settled && !full && data.failure === null,
    rows.length < ROWS_WITHOUT_SCROLLING,
    showLater,
  );
  const holdPlace = useHoldPlace(root, data.span?.back ?? 0);
  useReturnPlace(root, board !== null);
  const onOpen = useCallback(
    (row: StationBoardRow) => {
      if (row.train.tripInstanceId !== null) {
        openTrainFromBoard(station, row.train.tripInstanceId, row.key);
      }
    },
    [station],
  );
  if (board === null) {
    return (
      <div ref={root}>
        <BoardMissing data={data} timeUnknown={timeUnknown} />
      </div>
    );
  }
  const now = Date.parse(board.at);
  return (
    <div ref={root} className="flex flex-col gap-3">
      <div className={FOLDED_AT_HALF}>
        <HourSummary rows={all} now={now} copy={copy} />
      </div>
      <div className={cn(!isFiltering(filter) && FOLDED_AT_HALF)}>
        <BoardFilters rows={all} />
      </div>
      <div className="-mt-1 flex flex-col gap-0.5">
        <div
          className={cn(
            "flex items-center justify-between gap-2",
            span.back === 0 && FOLDED_AT_HALF,
          )}
        >
          <Button
            variant="quiet"
            className="-ml-2 h-8 px-2 text-[12px] max-sm:h-target"
            disabled={full}
            loading={data.loading && span.back !== data.span?.back}
            onClick={() => {
              holdPlace();
              showEarlier();
            }}
          >
            <ChevronUpIcon aria-hidden="true" />
            {copy.earlier}
          </Button>
          {span.back > 0 ? (
            <Button
              variant="quiet"
              className="-mr-2 h-8 px-2 text-[12px] max-sm:h-target"
              onClick={resetSpan}
            >
              {copy.backToNow}
            </Button>
          ) : null}
        </div>
        <ColumnHead direction={direction} rows={rows} copy={copy} />
        {rows.length === 0 ? (
          <BoardEmpty until={clock(Date.parse(board.window.to))} />
        ) : (
          <BoardList
            rows={rows}
            now={now}
            split={span.back > 0}
            direction={direction}
            onOpen={onOpen}
          />
        )}
        <div ref={end} className={cn("flex justify-center pt-1", full && "hidden")}>
          <Button
            variant="quiet"
            loading={data.loading && span.ahead !== data.span?.ahead}
            onClick={showLater}
          >
            <ChevronDownIcon aria-hidden="true" />
            {copy.later}
          </Button>
        </div>
      </div>
      <BoardFoot data={data} full={full} />
    </div>
  );
}
