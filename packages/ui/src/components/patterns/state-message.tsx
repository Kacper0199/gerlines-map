import type { ReactNode } from "react";
import { ErrorIcon, InfoIcon } from "../../icons/index.ts";
import { cn } from "../../lib/cn.ts";

export type StateKind = "empty" | "error";

export interface StateMessageProps {
  readonly kind: StateKind;
  readonly title: string;
  readonly description?: ReactNode;
  /** One action at most, usually a secondary Button such as Try again. */
  readonly action?: ReactNode;
  readonly icon?: ReactNode;
  readonly className?: string;
}

/**
 * An empty or failed state (DESIGN.md, polish rules of 2026-12-07): one 24 px icon, one strong line, one muted line and one
 * action, centred in the space the content would take. An error is an alert; an empty result is a polite status.
 */
export function StateMessage({
  kind,
  title,
  description,
  action,
  icon,
  className,
}: StateMessageProps) {
  return (
    <div
      role={kind === "error" ? "alert" : "status"}
      data-slot="state-message"
      data-kind={kind}
      className={cn("flex flex-col items-center gap-1 px-6 py-10 text-center", className)}
    >
      <span
        data-slot="state-icon"
        aria-hidden="true"
        className={cn(
          "mb-1 flex size-6 items-center justify-center [&_svg]:block [&_svg]:size-6",
          kind === "error" ? "text-error" : "text-ink-muted",
        )}
      >
        {icon ??
          (kind === "error" ? <ErrorIcon aria-hidden="true" /> : <InfoIcon aria-hidden="true" />)}
      </span>
      <p className="m-0 max-w-[36ch] font-semibold text-[15px] text-ink leading-[1.4]">{title}</p>
      {description ? (
        <p className="m-0 max-w-[44ch] text-[13px] text-ink-muted leading-[1.45]">{description}</p>
      ) : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}

export interface SkeletonRowsProps {
  readonly rows: number;
  /** The height of the real row, so nothing moves when the data arrives (44 to 46 px in panels). */
  readonly rowHeight: number;
  /** The wait in words for screen readers, said once for the whole list. */
  readonly label: string;
  readonly className?: string;
}

/** A loading list in the shape of its rows; the pulse stops under reduced motion. */
export function SkeletonRows({ rows, rowHeight, label, className }: SkeletonRowsProps) {
  return (
    <div role="status" data-slot="skeleton-rows" className={cn("flex flex-col gap-1", className)}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: the rows are identical placeholders
          key={index}
          aria-hidden="true"
          data-slot="skeleton-row"
          className="flex items-center gap-3 rounded-lg px-3"
          style={{ height: `${rowHeight}px` }}
        >
          <span className="size-5 shrink-0 animate-pulse rounded-pill bg-raised motion-reduce:animate-none" />
          <span
            className="h-3 animate-pulse rounded-md bg-raised motion-reduce:animate-none"
            style={{ width: `${48 + ((index * 17) % 36)}%` }}
          />
          <span className="ml-auto h-3 w-10 animate-pulse rounded-md bg-raised motion-reduce:animate-none" />
        </div>
      ))}
    </div>
  );
}
