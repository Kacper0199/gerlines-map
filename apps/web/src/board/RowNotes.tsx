import type { BoardCopy } from "@gerlines/i18n/board";
import type { StationBoardRow } from "@gerlines/schema/station-board";
import { cn } from "@gerlines/ui";
import { noteTone, type RowNote } from "./row-notes.ts";

/**
 * The first note of a row in full and a count of the others, which the train itself lists. It never ends in an
 * ellipsis: a long note breaks at its spaces.
 */
export function RowNotes({
  row,
  notes,
  copy,
  className,
  countClassName,
  slot,
}: {
  row: StationBoardRow;
  notes: readonly RowNote[];
  copy: BoardCopy;
  className?: string;
  countClassName?: string;
  slot: string;
}) {
  const [first, ...rest] = notes;
  if (first === undefined) return null;
  const others = rest.map((note) => note.text).join(", ");
  return (
    <span
      data-slot={slot}
      className={cn("content-enter flex min-w-0 shrink items-start justify-end gap-1.5", className)}
    >
      <span className={cn("min-w-0 text-right", noteTone(row, first.kind))}>{first.text}</span>
      {rest.length === 0 ? null : (
        <span
          title={others}
          className={cn(
            "num inline-flex shrink-0 items-center rounded-pill border border-hairline px-1.5 text-ink-muted",
            countClassName,
          )}
        >
          <span aria-hidden="true">+{rest.length}</span>
          <span className="sr-only">{copy.notesMore(rest.length, others)}</span>
        </span>
      )}
    </span>
  );
}
