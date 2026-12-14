import type { BoardCopy } from "@gerlines/i18n/board";
import type { StationBoardRow } from "@gerlines/schema/station-board";
import { cn, delayChipText } from "@gerlines/ui";
import { type BoardStatus, type RowPlatform, statusOf } from "./model.ts";

const PILL =
  "inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-pill px-2 font-semibold text-[13px] leading-none";

/** The tone of a delay class as text: 15 minutes and more is always a filled pill instead (DESIGN.md, Colors). */
export const LEVEL_PILL = {
  ok: "bg-delay-ok-fill text-delay-ok-text",
  minor: "bg-delay-minor-fill text-delay-minor-text",
  major: "bg-delay-major-fill text-delay-major-text",
  severe: "bg-delay-severe-fill text-on-delay-severe",
} as const;

/** The tone of a delay class as text; 15 minutes and more beside a filled status pill in the same row. */
const LEVEL_TEXT = {
  ok: "text-delay-ok-text",
  minor: "text-delay-minor-text",
  major: "text-delay-major-text",
  severe: "text-delay-major-text",
} as const;

/**
 * The tone of an expected time: coloured text in its delay class, never a fill, so a board row holds one filled block,
 * the status pill.
 */
export function expectedTone(row: StationBoardRow): string {
  const status = statusOf(row);
  if (status.kind !== "delay") return "text-ink-muted";
  return LEVEL_TEXT[status.level];
}

/** The status in full words for screen readers and tooltips. */
export function statusWords(status: BoardStatus, copy: BoardCopy): string {
  if (status.kind === "cancelled") return copy.cancelled;
  if (status.kind === "none") return copy.planOnly;
  if (status.minutes === 0) return copy.onTime;
  return status.minutes > 0
    ? copy.minutesLate(String(status.minutes))
    : copy.minutesEarly(String(-status.minutes));
}

export function StatusPill({
  status,
  copy,
  className,
}: {
  status: BoardStatus;
  copy: BoardCopy;
  className?: string;
}) {
  const words = <span className="sr-only">{statusWords(status, copy)}</span>;
  if (status.kind === "cancelled") {
    return (
      <span className={cn(PILL, "border border-delay-major-text text-delay-major-text", className)}>
        {copy.cancelled}
      </span>
    );
  }
  if (status.kind === "none") {
    return (
      <span className={cn(PILL, "px-0 font-normal text-ink-muted", className)}>
        {words}
        <span
          aria-hidden="true"
          className="size-[0.55em] rounded-full border border-hairline-strong"
        />
        <span aria-hidden="true">{copy.planShort}</span>
      </span>
    );
  }
  return (
    <span data-level={status.level} className={cn(PILL, LEVEL_PILL[status.level], className)}>
      {words}
      <span aria-hidden="true" className="size-[0.45em] rounded-full bg-current" />
      <span aria-hidden="true" className={status.minutes === 0 ? undefined : "num"}>
        {status.minutes === 0 ? copy.onTime : delayChipText(status.minutes)}
      </span>
    </span>
  );
}

export function PlatformChip({
  platform,
  copy,
  className,
  inline = false,
}: {
  platform: RowPlatform;
  copy: BoardCopy;
  className?: string;
  /** In a row's line: the line's height, the planned platform struck beside it. */
  inline?: boolean;
}) {
  const changed = platform.replaced !== null;
  return (
    <span
      className={cn(
        "inline-flex gap-0.5",
        inline ? "flex-row items-center gap-1" : "flex-col items-end",
        className,
      )}
    >
      <span className="sr-only">{copy.track(platform.shown)}</span>
      <span
        aria-hidden="true"
        className={cn(
          "num inline-flex items-center whitespace-nowrap rounded-md px-1.5 font-semibold text-ink leading-none",
          inline ? "h-5 text-[12px]" : "h-6 text-[13px]",
          changed ? "bg-delay-minor-fill text-delay-minor-text" : "bg-raised",
        )}
      >
        {platform.shown}
      </span>
      {changed ? (
        <s className="num text-[11px] text-ink-muted leading-none">
          <span className="sr-only">{copy.planned} </span>
          {platform.replaced}
        </s>
      ) : null}
    </span>
  );
}
