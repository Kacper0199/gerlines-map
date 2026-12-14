import { useCallback, useEffect, useState } from "react";
import { restoreFocus, slotButton } from "../../../a11y/focus.ts";
import { closeOnOtherOverlay, overlayOpened } from "../overlay.ts";

/** The layers card of either shell: open or not, and Escape from it, from its button or from nowhere closes it. */
export function useLayersCard() {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => {
    setOpen(false);
    restoreFocus(slotButton("layers-button"));
  }, []);
  useEffect(() => (open ? closeOnOtherOverlay("layers", () => setOpen(false)) : undefined), [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const focused = document.activeElement;
      const here =
        focused === document.body ||
        focused === slotButton("layers-button")() ||
        document.getElementById("layers-area")?.contains(focused);
      if (!here) return;
      event.preventDefault();
      close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, close]);
  const toggle = useCallback(
    () =>
      setOpen((value) => {
        if (!value) overlayOpened("layers");
        return !value;
      }),
    [],
  );
  return { open, toggle, close };
}
