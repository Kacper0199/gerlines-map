import { type ReactNode, useEffect, useRef, useState } from "react";
import { useObjectView } from "../chat/object-view.ts";
import { ObjectView } from "./ObjectView.tsx";

const RING_MS = 1200;

/** Gives the focus back to the chip that opened the view, and rings it a moment so the eye finds its place again. */
function useReturnToChip(chip: string | null | undefined): boolean {
  const last = useRef<string | null>(null);
  const [returned, setReturned] = useState(false);
  useEffect(() => {
    if (chip !== undefined) {
      last.current = chip;
      setReturned(false);
      return undefined;
    }
    const opener = last.current;
    if (opener === null) return undefined;
    last.current = null;
    setReturned(true);
    const target = document.querySelector<HTMLElement>(`[data-chip="${CSS.escape(opener)}"]`);
    target?.focus({ preventScroll: true });
    target?.setAttribute("data-returned", "");
    const timer = setTimeout(() => target?.removeAttribute("data-returned"), RING_MS);
    return () => clearTimeout(timer);
  }, [chip]);
  return returned;
}

/** The conversation with the object view over it; the conversation stays laid out underneath and keeps its scroll. */
export function ObjectLayer({ children }: { children: ReactNode }) {
  const shown = useObjectView((state) => state.shown);
  const turn = useObjectView((state) => state.turn);
  const returned = useReturnToChip(shown === null ? undefined : shown.chip);
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        inert={shown !== null}
        aria-hidden={shown !== null || undefined}
        data-view-move={returned ? "back" : undefined}
        className="flex min-h-0 flex-1 flex-col"
      >
        {children}
      </div>
      {shown === null ? null : <ObjectView key={turn} shown={shown} />}
    </div>
  );
}
