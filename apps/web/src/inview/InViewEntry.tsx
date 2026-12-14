import { useInViewCopy } from "@gerlines/i18n/inview";
import { cn, IconButton } from "@gerlines/ui";
import { ListIcon } from "@gerlines/ui/icons";
import { lazy, Suspense } from "react";
import { PANEL_BUTTON_CLASS } from "../components/shell/panel-button.ts";
import { usePanelOpen, usePanelStore } from "../state/panel-store.ts";
import { usePlaceStore } from "../state/place-store.ts";
import { useAppStore } from "../state/store.ts";

const InViewPanel = lazy(() => import("./InViewPanel.tsx"));

/** Opens the list in the card slot; a train or station card that was open gives way to it. */
export function showInView(): void {
  useAppStore.getState().select(null);
  usePlaceStore.getState().selectStation(null);
  usePanelStore.getState().open("inview");
}

/** The entry to the list of trains in view beside the count: pressed while the list is the view on top. */
export function InViewButton({ className }: { className?: string }) {
  const copy = useInViewCopy();
  const open = usePanelOpen("inview");
  return (
    <IconButton
      label={copy.open}
      tooltip
      tooltipSide="bottom"
      variant="secondary"
      aria-pressed={open}
      data-slot="inview-button"
      onClick={() => {
        if (open) {
          usePanelStore.getState().close("inview");
          return;
        }
        showInView();
      }}
      className={cn(PANEL_BUTTON_CLASS, className)}
    >
      <ListIcon aria-hidden="true" />
    </IconButton>
  );
}

/** The list in the card slot of the shell, loaded on demand. */
export function InViewSlot({ phone }: { phone: boolean }) {
  return (
    <Suspense fallback={null}>
      <InViewPanel phone={phone} />
    </Suspense>
  );
}
