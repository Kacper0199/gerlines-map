import type { DataSourceState } from "@gerlines/schema/status";
import { cn } from "@gerlines/ui";

/**
 * Filled ink when fresh, hollow when stale or not recorded, the error colour when down. `live` draws a fresh dot in the
 * live colour inside a soft ring that breathes, still under reduced motion: only the live readout of the time dock uses it.
 */
export function StatusDot({
  state,
  live = false,
  className,
}: {
  state: DataSourceState;
  live?: boolean;
  className?: string;
}) {
  const breathing = live && state === "ok";
  return (
    <span
      aria-hidden="true"
      data-state={state}
      data-live={breathing || undefined}
      className={cn(
        "size-2 shrink-0 rounded-full",
        state === "ok" && !breathing && "bg-ink",
        breathing && "live-dot bg-live",
        state === "down" && "bg-error",
        (state === "stale" || state === "not_recorded") &&
          "shadow-[inset_0_0_0_2px_var(--gl-ink-muted)]",
        className,
      )}
    />
  );
}
