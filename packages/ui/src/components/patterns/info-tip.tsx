import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import type { ReactNode } from "react";
import { InfoIcon } from "../../icons/index.ts";
import { cn } from "../../lib/cn.ts";

export interface InfoTipProps {
  /** The accessible name of the trigger, a question or an About phrase in the page's language. */
  readonly label: string;
  /** A short term shown in bold above the text; leave it out when the heading beside the trigger says it. */
  readonly title?: string;
  /** At most about 30 words, plus links if needed (DESIGN.md, polish rules of 2026-12-07). */
  readonly children: ReactNode;
  readonly side?: "top" | "bottom" | "left" | "right";
  readonly align?: "start" | "center" | "end";
  readonly className?: string;
}

const TRIGGER = cn(
  "focus-ring relative inline-flex size-6 shrink-0 items-center justify-center rounded-pill align-middle text-ink-muted leading-none",
  "transition-colors hover:bg-raised hover:text-ink active:translate-y-px aria-expanded:bg-raised aria-expanded:text-ink",
  "before:absolute before:-inset-2 before:content-['']",
  "[&_svg]:block [&_svg]:size-4",
);

/**
 * The info toggletip (DESIGN.md, polish rules of 2026-12-07): a 24 px button with a 16 px info glyph and a 40 px hit area that
 * opens a small popover holding an explanation, a method or a source note, instead of printing it as a paragraph.
 * It opens on press, touch and keyboard alike, never on hover; Escape, a press outside or a second press close it, and
 * the focus returns to the trigger.
 */
export function InfoTip({
  label,
  title,
  children,
  side = "bottom",
  align = "center",
  className,
}: InfoTipProps) {
  return (
    <PopoverPrimitive.Root data-slot="info-tip">
      <PopoverPrimitive.Trigger
        data-slot="info-tip-trigger"
        aria-label={label}
        className={cn(TRIGGER, className)}
      >
        <InfoIcon aria-hidden="true" />
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Positioner
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
          className="isolate z-50"
        >
          <PopoverPrimitive.Popup
            data-slot="info-tip-content"
            className="popup-surface popup-fade flex w-max min-w-[200px] max-w-[min(300px,calc(100vw-16px))] flex-col gap-1 px-3.5 py-3 text-[13px] text-ink leading-[1.45] outline-none"
          >
            {title ? (
              <PopoverPrimitive.Title className="m-0 font-semibold text-[13px] text-ink">
                {title}
              </PopoverPrimitive.Title>
            ) : null}
            <PopoverPrimitive.Description render={<div />} className="m-0 text-ink-muted">
              {children}
            </PopoverPrimitive.Description>
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
