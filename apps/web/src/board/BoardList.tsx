import { type BoardCopy, useBoardCopy } from "@gerlines/i18n/board";
import { useFormatters } from "@gerlines/i18n/react";
import type { BoardDirection, StationBoardRow } from "@gerlines/schema/station-board";
import { Fragment } from "react";
import { madeOnce } from "../made-once.ts";
import { BoardRow } from "./BoardRow.tsx";
import { platformColumnOf, timesOf } from "./model.ts";

function DayRule({ ms }: { ms: number }) {
  const { day } = useFormatters();
  return (
    <li className="border-hairline border-t px-2 pt-3 pb-1.5 font-semibold text-[13px] text-ink-muted">
      {day(ms)}
    </li>
  );
}

function NowRule({ text }: { text: string }) {
  return (
    <li data-slot="board-now" className="flex items-center gap-3 px-2 py-1.5">
      <span className="num font-semibold text-[12px] text-live">{text}</span>
      <span aria-hidden="true" className="h-px flex-1 bg-live" />
    </li>
  );
}

const plannedOf = (row: StationBoardRow, fallback: number) => {
  const time = row.scheduledTime ?? row.predictedTime;
  return time === null ? fallback : Date.parse(time);
};

const berlinDate = madeOnce(() => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }));

export function BoardList({
  rows,
  now,
  split,
  direction,
  onOpen,
}: {
  rows: readonly StationBoardRow[];
  now: number;
  /** Earlier trains are shown too, so the present needs its own line. */
  split: boolean;
  direction: BoardDirection;
  onOpen: (row: StationBoardRow) => void;
}) {
  const copy = useBoardCopy();
  const { clock } = useFormatters();
  const coming = split ? rows.findIndex((row) => timesOf(row).shown >= now) : -1;
  const dates = rows.map((row) => berlinDate().format(plannedOf(row, now)));
  const platforms = platformColumnOf(rows);
  return (
    <ul className="m-0 -mx-2 list-none p-0">
      {rows.map((row, index) => (
        <Fragment key={row.key}>
          {index > 0 && dates[index] !== dates[index - 1] ? (
            <DayRule ms={plannedOf(row, now)} />
          ) : null}
          {index > 0 && index === coming ? <NowRule text={copy.now(clock(now))} /> : null}
          <BoardRow
            row={row}
            direction={direction}
            gone={split && timesOf(row).shown < now}
            platforms={platforms}
            onOpen={onOpen}
          />
        </Fragment>
      ))}
    </ul>
  );
}

export function ColumnHead({
  direction,
  rows,
  copy,
}: {
  direction: BoardDirection;
  rows: readonly StationBoardRow[];
  copy: BoardCopy;
}) {
  const platforms = platformColumnOf(rows);
  return (
    <div
      aria-hidden="true"
      className="grid grid-cols-[52px_minmax(0,1fr)_auto] gap-3 border-hairline border-b pb-1.5 text-[12px] text-ink-muted"
    >
      <span>{copy.colTime}</span>
      <span>{direction === "departures" ? copy.colTo : copy.colFrom}</span>
      <span className="flex gap-3">
        {platforms ? (
          <span data-slot="board-platform-head" className="min-w-12 text-right">
            {copy.colPlatform}
          </span>
        ) : null}
        <span className="min-w-[76px] text-right">{copy.colStatus}</span>
      </span>
    </div>
  );
}
