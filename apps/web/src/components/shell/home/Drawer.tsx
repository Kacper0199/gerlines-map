import { useCopy } from "@gerlines/i18n/react";
import { cn, SoonTag } from "@gerlines/ui";
import { ChevronDownIcon, type Icon } from "@gerlines/ui/icons";
import { type ReactNode, useId, useState } from "react";
import { askForRoom } from "./room.ts";

/** A platter that groups drawers, with a hairline between them that starts under the titles. */
export function DrawerGroup({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      data-slot="drawer-group"
      className={cn(
        "flex flex-col rounded-2xl bg-platter p-0.5 [&>*+*]:before:absolute [&>*+*]:before:top-0 [&>*+*]:before:right-3 [&>*+*]:before:left-11 [&>*+*]:before:h-px [&>*+*]:before:bg-hairline [&>*]:relative",
        className,
      )}
    >
      {children}
    </div>
  );
}

const HEAD =
  "flex min-h-[46px] w-full items-center gap-3 rounded-lg px-3 text-left transition-colors";

function Head({ icon: IconOf, title }: { icon: Icon; title: string }) {
  return (
    <>
      <IconOf size={20} className="shrink-0 text-ink-muted" />
      <span className="min-w-0 flex-1 font-semibold text-[15px] text-ink">{title}</span>
    </>
  );
}

/**
 * A drawer of the panel: a 46 px head with an icon, the title, a summary of its state and a caret; the body opens with
 * its height and a fade in one 200 ms transition of its grid row, which follows content that grows while it opens; a
 * cut under reduced motion. A body that loads shows rows of its final shape at once, so nothing jumps after it opened. The body mounts on the first opening and then stays, so
 * its state survives closing; a closed body is inert. Without a body the drawer is not available yet and says so with
 * the Soon tag. The body's clip box is its own containing block, so nothing positioned inside a closed body reaches past
 * it and stretches the scroll of the panel.
 */
export function Drawer({
  id,
  icon,
  title,
  summary,
  defaultOpen = false,
  children,
}: {
  id: string;
  icon: Icon;
  title: string;
  summary?: ReactNode;
  defaultOpen?: boolean;
  /** The body; leave it out for a drawer that is not built yet. */
  children?: ReactNode;
}) {
  const { soon } = useCopy();
  const [open, setOpen] = useState(defaultOpen);
  const [mounted, setMounted] = useState(defaultOpen);
  const bodyId = useId();
  if (children === undefined) {
    return (
      <section data-slot="drawer" data-drawer={id} data-available="false">
        <h2 className="m-0">
          <button type="button" disabled className={cn(HEAD, "cursor-default")}>
            <Head icon={icon} title={title} />
            <SoonTag label={soon.tag} description={soon.description} />
          </button>
        </h2>
      </section>
    );
  }
  return (
    <section data-slot="drawer" data-drawer={id} data-open={open}>
      <h2 className="m-0">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onPointerEnter={() => setMounted(true)}
          onFocus={() => setMounted(true)}
          onClick={() => {
            setMounted(true);
            if (!open) askForRoom();
            setOpen(!open);
          }}
          className={cn(
            HEAD,
            "focus-ring hover:bg-raised-hover active:bg-raised-active focus-visible:outline-offset-[-2px]!",
          )}
        >
          <Head icon={icon} title={title} />
          {summary === undefined ? null : (
            <span className="max-w-[45%] truncate text-[13px] text-ink-muted">{summary}</span>
          )}
          <ChevronDownIcon
            size={16}
            className={cn(
              "shrink-0 text-ink-muted transition-transform duration-(--gl-duration-panel) motion-reduce:transition-none",
              open && "rotate-180",
            )}
          />
        </button>
      </h2>
      <div id={bodyId} inert={!open} data-open={open} className="section-reveal">
        <div className="relative overflow-hidden">
          {mounted ? <div className="px-3 pt-1 pb-3">{children}</div> : null}
        </div>
      </div>
    </section>
  );
}
