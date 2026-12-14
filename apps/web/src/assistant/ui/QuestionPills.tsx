import { cn } from "@gerlines/ui";
import { ArrowRightIcon } from "@gerlines/ui/icons";
import { useId } from "react";

/**
 * Questions to ask with one press: pills as wide as their words to start a conversation, or full-width rows with an
 * arrow after an answer, where they read as the next step.
 */
export function QuestionPills({
  label,
  items,
  rows = false,
  onAsk,
}: {
  label: string;
  items: readonly { readonly key: string; readonly text: string }[];
  rows?: boolean;
  onAsk: (index: number) => void;
}) {
  const id = useId();
  if (items.length === 0) return null;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h4 id={id} className="type-label m-0 text-ink-muted">
        {label}
      </h4>
      <ul
        className={cn(
          "m-0 flex list-none p-0",
          rows ? "flex-col divide-y divide-hairline" : "flex-wrap gap-2",
        )}
      >
        {items.map((item, index) => (
          <li key={item.key} className={rows ? "max-w-full py-0.5" : "max-w-full"}>
            {rows ? (
              <button
                type="button"
                data-slot="chat-followup"
                onClick={() => onAsk(index)}
                className="focus-ring group/row flex min-h-target w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left text-[14px] text-ink leading-[1.35] transition-colors duration-150 hover:bg-raised active:bg-raised-active"
              >
                <ArrowRightIcon
                  size={16}
                  aria-hidden="true"
                  className="block shrink-0 text-ink-muted transition-[color,translate] duration-150 ease-(--gl-ease-out) group-hover/row:translate-x-0.5 group-hover/row:text-ink"
                />
                <span className="min-w-0 flex-1">{item.text}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onAsk(index)}
                className="focus-ring press-feedback min-h-target rounded-[20px] border border-hairline-strong/60 bg-platter px-3.5 py-2 text-left font-semibold text-[14px] text-ink leading-[1.35] transition-colors duration-150 hover:bg-raised-hover active:bg-raised-active"
              >
                {item.text}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
