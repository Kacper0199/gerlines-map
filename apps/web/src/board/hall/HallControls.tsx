import { useBoardCopy } from "@gerlines/i18n/board";
import type { BoardDirection } from "@gerlines/schema/station-board";
import { cn, IconButton } from "@gerlines/ui";
import { CloseIcon, ExpandIcon } from "@gerlines/ui/icons";
import { useEffect, useState } from "react";
import { Segmented } from "../../components/shell/Segmented.tsx";
import { useBoardStore } from "../store.ts";

const IDLE_MS = 3_000;

/** True while the pointer moves or a key was pressed lately: a display on a wall shows no controls. */
function useAwake(): boolean {
  const [awake, setAwake] = useState(true);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const wake = () => {
      setAwake(true);
      clearTimeout(timer);
      timer = setTimeout(() => setAwake(false), IDLE_MS);
    };
    wake();
    const events = ["pointermove", "pointerdown", "keydown"] as const;
    for (const event of events) window.addEventListener(event, wake);
    return () => {
      clearTimeout(timer);
      for (const event of events) window.removeEventListener(event, wake);
    };
  }, []);
  return awake;
}

export function HallControls({
  direction,
  onClose,
}: {
  direction: BoardDirection;
  onClose: () => void;
}) {
  const copy = useBoardCopy();
  const setView = useBoardStore((state) => state.setView);
  const awake = useAwake();
  return (
    <div
      data-slot="hall-controls"
      className={cn(
        "glass-chrome absolute bottom-6 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-pill p-1 text-[15px] transition-opacity duration-(--gl-duration-panel) focus-within:opacity-100",
        awake ? "opacity-100" : "opacity-0",
      )}
    >
      <Segmented
        onGlass
        value={direction}
        onValueChange={setView}
        label={copy.views}
        options={[
          { value: "departures", label: copy.departures },
          { value: "arrivals", label: copy.arrivals },
        ]}
      />
      {document.fullscreenEnabled ? (
        <IconButton
          label={copy.hallFullscreen}
          tooltip
          onClick={() => {
            void (
              document.fullscreenElement
                ? document.exitFullscreen()
                : document.documentElement.requestFullscreen()
            ).catch(() => undefined);
          }}
        >
          <ExpandIcon aria-hidden="true" />
        </IconButton>
      ) : null}
      <IconButton label={copy.hallClose} tooltip onClick={onClose}>
        <CloseIcon aria-hidden="true" />
      </IconButton>
    </div>
  );
}
