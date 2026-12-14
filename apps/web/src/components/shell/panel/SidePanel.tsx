import { cn } from "@gerlines/ui";
import { Suspense } from "react";
import { EscapeHidden } from "../../../hooks/use-escape.ts";
import { useSideStore } from "../../../state/side-store.ts";
import { SIDE_PANEL_ID, sideTabId } from "../SideSwitch.tsx";
import { PanelStack } from "./PanelStack.tsx";
import { ASSISTANT_SLOT } from "./slots.ts";

function Assistant({ phone }: { phone: boolean }) {
  const { Panel } = ASSISTANT_SLOT;
  return (
    <div data-slot="assistant-panel" className="flex min-h-0 flex-1 flex-col">
      <Suspense fallback={null}>
        <Panel phone={phone} />
      </Suspense>
    </div>
  );
}

/**
 * The one side panel under the switch (DESIGN.md, Layout): the navigation stack of Explore, or the assistant. Explore
 * stays mounted behind the assistant, so its scroll position and open drawers are there when the visitor comes back.
 */
export function SidePanel({
  phone = false,
  className,
}: {
  /** In the phone sheet, which is the surface itself: the panel then draws none of its own. */
  phone?: boolean;
  className?: string;
}) {
  const side = useSideStore((state) => state.side);
  return (
    <div
      id={SIDE_PANEL_ID}
      role="tabpanel"
      aria-labelledby={sideTabId(side)}
      data-slot="side-panel"
      data-side={side}
      className={cn(
        "pointer-events-auto flex min-h-0 flex-col overflow-hidden",
        phone ? "flex-1" : "panel-surface",
        side === "assistant" && "flex-1",
        className,
      )}
    >
      {side === "assistant" ? <Assistant phone={phone} /> : null}
      <div className={side === "explore" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <EscapeHidden value={side !== "explore"}>
          <PanelStack phone={phone} />
        </EscapeHidden>
      </div>
    </div>
  );
}
