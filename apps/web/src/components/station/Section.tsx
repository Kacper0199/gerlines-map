import { useStationCardCopy } from "@gerlines/i18n/station-card";
import type { SignalSource } from "@gerlines/schema/signals";
import { cn, Skeleton } from "@gerlines/ui";
import { ChevronDownIcon, type Icon } from "@gerlines/ui/icons";
import { type ReactNode, useId, useState } from "react";
import { SourceNote } from "../../board/SourceNote.tsx";
import type { TimedAnswer } from "../../layers/use-timed-answer.ts";

/**
 * One section of the station card: a head with an icon, the title and the answer in a few words, so a closed section
 * already says how things stand, and a body that opens with its height.
 */
export function Section({
  icon: IconOf,
  title,
  summary,
  tone = "muted",
  defaultOpen = false,
  children,
}: {
  icon: Icon;
  title: string;
  summary?: ReactNode;
  tone?: "muted" | "ok" | "alert";
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState<boolean | null>(null);
  const shown = open ?? defaultOpen;
  const bodyId = useId();
  return (
    <section data-slot="station-section" data-open={shown}>
      <h3 className="m-0">
        <button
          type="button"
          aria-expanded={shown}
          aria-controls={bodyId}
          onClick={() => setOpen(!shown)}
          className="focus-ring flex min-h-[46px] w-full items-center gap-3 rounded-lg px-3 text-left transition-colors hover:bg-raised-hover focus-visible:outline-offset-[-2px]! active:bg-raised-active"
        >
          <IconOf size={20} className="shrink-0 text-ink-muted" />
          <span className="min-w-0 flex-1 font-semibold text-[15px] text-ink">{title}</span>
          {summary === undefined ? null : (
            <span
              className={cn(
                "flex max-w-[52%] items-center gap-1.5 text-right font-normal text-[13px] leading-[1.2]",
                tone === "muted" ? "text-ink-muted" : "text-ink",
              )}
            >
              {tone === "muted" ? null : (
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    tone === "ok" ? "bg-live" : "bg-delay-major-text",
                  )}
                />
              )}
              {summary}
            </span>
          )}
          <ChevronDownIcon
            size={16}
            className={cn(
              "shrink-0 text-ink-muted transition-transform duration-(--gl-duration-panel) motion-reduce:transition-none",
              shown && "rotate-180",
            )}
          />
        </button>
      </h3>
      <div
        id={bodyId}
        inert={!shown}
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-(--gl-duration-panel) ease-out motion-reduce:transition-none",
          shown ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="flex flex-col gap-3 px-3 pt-1 pb-3.5">{children}</div>
        </div>
      </div>
    </section>
  );
}

/** The answer once it is there, and in its place the waiting or failed state in the same spot. */
export function Answered<T>({
  held,
  children,
}: {
  held: TimedAnswer<T>;
  children: (answer: T) => ReactNode;
}) {
  const copy = useStationCardCopy();
  if (held.answer !== null) return children(held.answer);
  if (held.phase === "error") return <Muted>{copy.failed}</Muted>;
  return (
    <div role="status">
      <span className="sr-only">{copy.loading}</span>
      <Skeleton className="h-14" />
    </div>
  );
}

export function Muted({ children }: { children: ReactNode }) {
  return <p className="m-0 text-[13px] text-ink-muted leading-[1.4]">{children}</p>;
}

/** The lines of the sources that have data at this time, each word for word as the source asks for it. */
export function SignalSources({ sources }: { sources: readonly SignalSource[] }) {
  return (
    <SourceNote
      sources={sources
        .filter(({ newestKnownAt }) => newestKnownAt !== null)
        .map(({ id, attribution, link, licence }) => ({
          key: id,
          text: attribution,
          link,
          licence: licence.id,
        }))}
    />
  );
}
