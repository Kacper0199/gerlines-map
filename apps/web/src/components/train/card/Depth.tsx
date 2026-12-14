import { cn } from "@gerlines/ui";
import { ChevronDownIcon, type Icon } from "@gerlines/ui/icons";
import { type ReactNode, useId, useState } from "react";

/** The platter of the card's deeper rows, with a hairline between them that starts under the titles. */
export function DepthGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} data-slot="depth-group" className="px-3">
      <div className="flex flex-col rounded-2xl bg-platter p-0.5 [&>*+*]:before:absolute [&>*+*]:before:top-0 [&>*+*]:before:right-3 [&>*+*]:before:left-11 [&>*+*]:before:h-px [&>*+*]:before:bg-hairline [&>*]:relative">
        {children}
      </div>
    </section>
  );
}

const HEAD =
  "focus-ring flex min-h-[46px] w-full items-center gap-3 rounded-xl px-3 text-left transition-colors hover:bg-raised-hover active:bg-raised-active focus-visible:outline-offset-[-2px]!";

/**
 * One deeper row of the card: an icon, the name, what it holds in a few words and a caret. The body opens under it
 * with its height and a fade, a cut under reduced motion; it mounts on the first opening and a closed body is inert.
 * `open` and `onOpenChange` hand the state to the caller, for a row whose opening does something on the map.
 */
export function DepthRow({
  id,
  icon: IconOf,
  title,
  summary,
  open: controlled,
  onOpenChange,
  defaultOpen = false,
  children,
}: {
  id: string;
  icon: Icon;
  title: string;
  summary?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [own, setOwn] = useState(defaultOpen);
  const open = controlled ?? own;
  const [mounted, setMounted] = useState(open);
  const bodyId = useId();
  if (open && !mounted) setMounted(true);
  return (
    <div data-slot="depth-row" data-row={id} data-open={open}>
      <h3 className="m-0">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => {
            setOwn(!open);
            onOpenChange?.(!open);
          }}
          className={HEAD}
        >
          <IconOf size={20} aria-hidden="true" className="shrink-0 text-ink-muted" />
          <span className="min-w-0 shrink-0 font-semibold text-[15px] text-ink">{title}</span>
          <span
            data-slot="depth-summary"
            className="min-w-0 flex-1 truncate text-right text-[13px] text-ink-muted"
          >
            {summary}
          </span>
          <ChevronDownIcon
            size={16}
            aria-hidden="true"
            className={cn(
              "shrink-0 text-ink-muted transition-transform duration-(--gl-duration-panel) motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
        </button>
      </h3>
      <div
        id={bodyId}
        inert={!open}
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-(--gl-duration-panel) ease-out motion-reduce:transition-none",
          open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="min-h-0 overflow-hidden">
          {mounted ? (
            <div className="px-3 pt-1 pb-3 [&>section]:border-t-0 [&>section]:px-0 [&>section]:pt-0 [&>section]:pb-0 [&>section>h3]:hidden">
              {children}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
