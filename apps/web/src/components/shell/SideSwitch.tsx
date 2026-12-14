import { useCopy } from "@gerlines/i18n/react";
import { cn } from "@gerlines/ui";
import type { KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { useSideStore } from "../../state/side-store.ts";
import { SIDES, type Side, sideSwitchModel } from "../../theme/side-switch.ts";

export const SIDE_PANEL_ID = "side-panel";

const KEY_STEPS: Readonly<Record<string, number | "first" | "last">> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
  Home: "first",
  End: "last",
};

export function sideTabId(side: Side): string {
  return `side-tab-${side}`;
}

/** Chooses a side and moves the focus to its tab, which the phone renders anew in the other card. */
export function chooseSide(side: Side, focus: boolean): void {
  flushSync(() => useSideStore.getState().setSide(side));
  if (focus) document.getElementById(sideTabId(side))?.focus();
}

/**
 * The pill switch on top of the side panel (DESIGN.md, Side switch): two tabs on the glass track, the chosen one ink on
 * a thumb that slides in 240 ms, a cut under reduced motion. Arrow keys, Home and End move between the sides.
 */
export function SideSwitch({ tonal = false, className }: { tonal?: boolean; className?: string }) {
  const copy = useCopy();
  const model = sideSwitchModel(copy);
  const side = useSideStore((state) => state.side);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = SIDES.indexOf(side);
    const count = SIDES.length;
    const step = KEY_STEPS[event.key];
    if (step === undefined) return;
    const next =
      step === "first" ? 0 : step === "last" ? count - 1 : (index + step + count) % count;
    const target = SIDES[next];
    if (target === undefined) return;
    event.preventDefault();
    chooseSide(target, true);
  };
  return (
    <div
      role="tablist"
      aria-label={model.label}
      data-slot="side-switch"
      data-side={side}
      onKeyDown={onKeyDown}
      className={cn(
        "pointer-events-auto relative grid h-12 shrink-0 grid-cols-2 rounded-pill p-1",
        tonal ? "bg-raised" : "glass-track",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "absolute inset-y-1 left-1 w-[calc(50%-0.25rem)] rounded-pill bg-switch-thumb shadow-thumb",
          "transition-transform duration-(--gl-duration-switch) ease-out motion-reduce:transition-none",
          side === "assistant" && "translate-x-full",
        )}
      />
      {model.segments.map((segment) => {
        const chosen = segment.side === side;
        return (
          <button
            key={segment.side}
            id={sideTabId(segment.side)}
            type="button"
            role="tab"
            aria-selected={chosen}
            aria-controls={SIDE_PANEL_ID}
            tabIndex={chosen ? 0 : -1}
            onClick={() => chooseSide(segment.side, true)}
            className={cn(
              "focus-ring relative z-10 flex min-w-0 items-center justify-center rounded-pill px-3 font-semibold text-[15px] transition-colors focus-visible:outline-offset-[-2px]!",
              chosen ? "text-ink" : "text-ink-muted hover:text-ink",
            )}
          >
            <span className="control-label min-w-0 truncate">{segment.label}</span>
          </button>
        );
      })}
    </div>
  );
}
