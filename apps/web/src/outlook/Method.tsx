import { useOutlookCopy } from "@gerlines/i18n/outlook";
import { ChevronDownIcon } from "@gerlines/ui/icons";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { type MethodSection, useMethodSlot } from "./methods.tsx";

/**
 * How the figures of `section` were counted and tested: in the Outlook tab a part of its one disclosure at the end,
 * elsewhere folded away under one line.
 */
export function Method({ section, children }: { section: MethodSection; children: ReactNode }) {
  const { outlook } = useOutlookCopy();
  const slot = useMethodSlot(section);
  if (slot !== null) {
    return slot
      ? createPortal(<div className="flex flex-col gap-1.5">{children}</div>, slot)
      : null;
  }
  return (
    <details data-slot="method" className="group/method type-caption text-ink-muted">
      <summary className="focus-ring type-label flex min-h-target cursor-pointer list-none items-center gap-1.5 rounded-md text-ink [&::-webkit-details-marker]:hidden">
        {outlook.method}
        <ChevronDownIcon
          aria-hidden="true"
          className="size-4 text-ink-muted transition-transform group-open/method:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <div className="flex flex-col gap-1.5 pb-1">{children}</div>
    </details>
  );
}
