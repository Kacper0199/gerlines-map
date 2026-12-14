import type { OutlookGroup, StationSize, TransferSuccess } from "@gerlines/schema/outlooks";

export type TransferTable = NonNullable<TransferSuccess["table"]>;

export interface TransferChoice {
  readonly planned: number;
  readonly from: OutlookGroup;
  readonly to: OutlookGroup;
  readonly size: StationSize;
}

export interface MinuteChance {
  readonly minute: number;
  /** Null where the cell this minute lies in did not pass both tests. */
  readonly chance: number | null;
  readonly pairs: number;
}

/** The chance for every planned minute of one combination; a combination without a cell has none. */
export function chancesOf(
  table: TransferTable,
  { from, to, size }: Omit<TransferChoice, "planned">,
): MinuteChance[] {
  const [first, last] = table.slack;
  const cell = table.cells.find(
    (item) => item.from === from && item.to === to && item.size === size,
  );
  return Array.from({ length: last - first + 1 }, (_, index) => ({
    minute: first + index,
    chance: cell?.chance[index] ?? null,
    pairs: cell?.pairs[index] ?? 0,
  }));
}

/** The runs of neighbouring minutes without a chance, for one mark each. */
export function gapsOf(minutes: readonly MinuteChance[]): { from: number; to: number }[] {
  const gaps: { from: number; to: number }[] = [];
  for (const { minute, chance } of minutes) {
    if (chance !== null) continue;
    const open = gaps.at(-1);
    if (open !== undefined && open.to === minute - 1) open.to = minute;
    else gaps.push({ from: minute, to: minute });
  }
  return gaps;
}
