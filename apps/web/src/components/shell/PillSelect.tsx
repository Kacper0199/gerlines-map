import { cn } from "@gerlines/ui";
import { ChevronDownIcon } from "@gerlines/ui/icons";
import type { ComponentProps } from "react";

/** A native list in the form of the other pressable pills, with the caret of the drawers. */
export function PillSelect({ className, children, ...props }: ComponentProps<"select">) {
  return (
    <span className={cn("relative flex min-w-0", className)}>
      <select
        {...props}
        className="focus-ring h-9 w-full min-w-0 cursor-pointer appearance-none truncate rounded-pill border-0 bg-raised pr-8 pl-3 font-semibold text-[13px] text-ink transition-colors hover:bg-raised-hover max-sm:h-target"
      >
        {children}
      </select>
      <ChevronDownIcon
        aria-hidden="true"
        size={14}
        className="pointer-events-none absolute inset-y-0 right-3 my-auto text-ink-muted"
      />
    </span>
  );
}
