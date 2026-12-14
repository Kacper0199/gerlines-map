import { useBoardCopy } from "@gerlines/i18n/board";
import { useCopy, useFormatters, useLocale } from "@gerlines/i18n/react";
import type { BoardDirection, StationBoardRow } from "@gerlines/schema/station-board";
import { CategoryMark, cn } from "@gerlines/ui";
import { apiTrainTitle } from "../../components/train/bare-name.ts";
import { usePlaceStore } from "../../state/place-store.ts";
import {
  endName,
  faceTimesOf,
  MINUTE_MS,
  markOf,
  platformOf,
  statusOf,
  timesOf,
  viaHighlights,
  viaOf,
  withoutOwnTown,
} from "../model.ts";
import { RowNotes } from "../RowNotes.tsx";
import { rowNotes } from "../row-notes.ts";
import { expectedTone, StatusPill } from "../StatusPill.tsx";
import { ViaStops } from "../ViaStops.tsx";
import { FlapText } from "./Flap.tsx";

/** The columns of the display, shared by its head and its rows. */
export const HALL_COLUMNS =
  "grid grid-cols-[12.6em_10.5em_minmax(0,1fr)_auto_11.5em] items-center gap-x-[1.6em]";

const VIA_MAX = 5;
const SLOT_DELAY_MS = 45;

interface SlotProps {
  readonly row: StationBoardRow | null;
  readonly slot: number;
  readonly now: number;
  readonly direction: BoardDirection;
  /** Positions of the platform flaps; 0 where the source names no platform at this station. */
  readonly platformLength: number;
}

function SlotTime({ row, slot }: { row: StationBoardRow | null; slot: number }) {
  const copy = useBoardCopy();
  const { clock } = useFormatters();
  const times = row === null ? null : faceTimesOf(row);
  const cancelled = row?.state === "cancelled";
  return (
    <span className="flex items-center gap-[0.9em]">
      <span className={cn("relative text-[1.95em]", cancelled && "text-ink-muted")}>
        {times?.expected == null ? null : <span className="sr-only">{copy.planned} </span>}
        <FlapText
          text={times === null ? "  :  " : clock(times.planned)}
          length={5}
          delayMs={slot * SLOT_DELAY_MS}
          className="font-semibold"
        />
      </span>
      {row === null || times?.expected == null ? null : (
        <span className={cn("num font-semibold text-[1.25em]", expectedTone(row))}>
          <span className="sr-only">{copy.expected} </span>
          {clock(times.expected)}
        </span>
      )}
    </span>
  );
}

/** What the train is and where it goes: rolls in when the slot gets another train. */
function SlotTrain({ row, direction }: { row: StationBoardRow; direction: BoardDirection }) {
  const copy = useBoardCopy();
  const locale = useLocale();
  const { train } = useCopy();
  const mark = markOf(row);
  const cancelled = row.state === "cancelled";
  const notes = rowNotes(row, direction, copy, locale);
  const station = usePlaceStore((state) => state.station?.name ?? "");
  const stops = withoutOwnTown(viaHighlights(viaOf(row), VIA_MAX), station);
  return (
    <>
      <span className="gl-hall-roll flex min-w-0 items-center gap-[0.45em] font-semibold text-[1.55em]">
        {mark === null ? null : (
          <CategoryMark category={mark} size={12} className="size-[0.62em]" />
        )}
        <span className="truncate">{apiTrainTitle(row.train, train)}</span>
      </span>
      <span className="gl-hall-roll flex min-w-0 flex-col gap-[0.1em]">
        <span
          className={cn(
            "truncate font-extrabold text-[1.85em] leading-[1.12] tracking-[-0.015em]",
            cancelled && "text-ink-muted line-through decoration-[0.05em]",
          )}
        >
          {endName(row) ?? copy.noEnd}
        </span>
        <span className="flex min-h-[1lh] min-w-0 items-start gap-[0.8em] text-[1.05em] leading-[1.25]">
          <ViaStops stops={stops} copy={copy} className="text-ink-muted" />
          <RowNotes
            row={row}
            notes={notes}
            copy={copy}
            slot="hall-notes"
            className="max-w-[75%] gap-[0.5em]"
            countClassName="h-[1.25em] text-[0.8em]"
          />
        </span>
      </span>
    </>
  );
}

function SlotPlatform({
  row,
  slot,
  length,
}: {
  row: StationBoardRow | null;
  slot: number;
  length: number;
}) {
  const copy = useBoardCopy();
  const platform = row === null ? null : platformOf(row);
  if (length === 0 || !platform?.shown) return <span />;
  const changed = platform.replaced !== null;
  return (
    <span className="relative flex items-center justify-end gap-[0.6em]">
      {changed ? (
        <s className="num text-[1.25em] text-ink-muted decoration-[0.08em]">
          <span className="sr-only">{copy.planned} </span>
          {platform.replaced}
        </s>
      ) : null}
      <span
        className={cn(
          "text-[1.95em]",
          changed && "text-delay-minor-text [--flap:var(--gl-delay-minor-fill)]",
        )}
      >
        <FlapText
          text={platform.shown}
          length={length}
          align="right"
          delayMs={slot * SLOT_DELAY_MS + 120}
          className="font-semibold"
        />
      </span>
    </span>
  );
}

/** One line of the display. The line stays and its train changes, as on a real one. */
export function HallRow({ row, slot, now, direction, platformLength }: SlotProps) {
  const copy = useBoardCopy();
  const due = row !== null && row.state !== "cancelled" && timesOf(row).shown < now + MINUTE_MS;
  return (
    <li
      className={cn(
        HALL_COLUMNS,
        "relative min-h-0 flex-1 border-hairline border-t",
        due &&
          "before:absolute before:inset-y-[18%] before:-left-[1.5em] before:w-[0.32em] before:rounded-pill before:bg-live",
      )}
    >
      <SlotTime row={row} slot={slot} />
      {row === null ? (
        <>
          <span />
          <span />
        </>
      ) : (
        <SlotTrain key={row.key} row={row} direction={direction} />
      )}
      <SlotPlatform row={row} slot={slot} length={platformLength} />
      <span className="flex justify-end">
        {row === null ? null : (
          <StatusPill
            key={row.key}
            status={statusOf(row)}
            copy={copy}
            className="gl-hall-roll h-[1.7em] gap-[0.45em] px-[0.75em] text-[1.35em]"
          />
        )}
      </span>
    </li>
  );
}
