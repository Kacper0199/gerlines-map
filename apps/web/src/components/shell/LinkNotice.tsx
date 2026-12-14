import { useCopy } from "@gerlines/i18n/react";
import { Button, cn } from "@gerlines/ui";
import { useEffect } from "react";
import { useLinesStore } from "../../lines/store.ts";
import { usePlaceStore } from "../../state/place-store.ts";
import { useAppStore } from "../../state/store.ts";
import { useLinkNotice } from "../../url/link-notice.ts";

/** Ends the notice when the visitor goes Back or opens a train, a station or a line. */
function useDismissOnMove(shown: boolean, dismiss: () => void): void {
  useEffect(() => {
    if (!shown) return;
    window.addEventListener("popstate", dismiss);
    const stops = [
      useAppStore.subscribe((next, before) => {
        if (next.selectedId !== before.selectedId) dismiss();
      }),
      usePlaceStore.subscribe((next, before) => {
        if (next.pendingStationId !== before.pendingStationId || next.station !== before.station)
          dismiss();
      }),
      useLinesStore.subscribe((next, before) => {
        if (next.lineId !== before.lineId) dismiss();
      }),
    ];
    return () => {
      window.removeEventListener("popstate", dismiss);
      for (const stop of stops) stop();
    };
  }, [shown, dismiss]);
}

/**
 * Says that what a link named is not found (a train, a line, a station of a journey); Close, Back or opening something
 * else ends it. Its status region stays in the page and the words are swapped in, so a screen reader reads them.
 */
export function LinkNotice({ className }: { className?: string }) {
  const copy = useCopy();
  const miss = useLinkNotice((state) => state.miss);
  const dismiss = useLinkNotice((state) => state.dismiss);
  useDismissOnMove(miss !== null, dismiss);
  const text = miss === null ? "" : copy.notFound[miss];
  return (
    <>
      <p role="status" className="sr-only">
        {text}
      </p>
      {miss === null ? null : (
        <div
          data-slot="link-notice"
          className={cn(
            "float-surface pointer-events-auto flex items-center gap-3 rounded-2xl py-1.5 pr-1.5 pl-4",
            className,
          )}
        >
          <p aria-hidden="true" className="type-label m-0 text-ink">
            {text}
          </p>
          <Button variant="secondary" onClick={dismiss} className="shrink-0">
            {copy.shell.nav.close}
          </Button>
        </div>
      )}
    </>
  );
}
