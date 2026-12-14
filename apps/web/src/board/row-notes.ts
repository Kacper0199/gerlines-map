import type { Locale } from "@gerlines/i18n";
import type { BoardCopy } from "@gerlines/i18n/board";
import { causeLabel } from "@gerlines/i18n/causes";
import type { BoardDirection, StationBoardRow } from "@gerlines/schema/station-board";
import { statusOf } from "./model.ts";

/** `changed`: an extra train or another end, a change to the service. `cause`: a reported cause. */
export interface RowNote {
  readonly kind: "changed" | "cause";
  readonly text: string;
}

/** What is out of the ordinary about a train, each note whole: changes to the service first, then the causes. */
export function rowNotes(
  row: StationBoardRow,
  direction: BoardDirection,
  copy: BoardCopy,
  locale: Locale,
): RowNote[] {
  const instead = row.plannedEnd?.name ?? null;
  const changed = [
    ...(row.state === "added" ? [copy.extra] : []),
    ...(instead === null
      ? []
      : [direction === "departures" ? copy.insteadTo(instead) : copy.insteadFrom(instead)]),
  ];
  const causes = row.causes.flatMap((code) => causeLabel(code, locale) ?? []);
  return [
    ...changed.map((text) => ({ kind: "changed" as const, text })),
    ...causes.map((text) => ({ kind: "cause" as const, text })),
  ];
}

/**
 * Red only where it ranks: a change to the service, a cancelled train and the 15 minutes and more class; every other
 * cause in muted ink, next to a time and a pill that already carry the delay colour.
 */
export function noteTone(row: StationBoardRow, kind: RowNote["kind"]): string {
  if (kind === "changed") return "text-delay-major-text";
  const status = statusOf(row);
  if (status.kind === "cancelled") return "text-delay-major-text";
  if (status.kind === "delay" && status.level === "severe") return "text-delay-major-text";
  return "text-ink-muted";
}
