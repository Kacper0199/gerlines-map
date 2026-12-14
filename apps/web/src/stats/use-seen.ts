import { type RefObject, useEffect, useState } from "react";

const AHEAD = "400px 0px";

/** The nearest ancestor that scrolls its content vertically, or null for the page itself. */
export function scrollParent(element: Element): Element | null {
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

/**
 * True once the element has come within 400 px of the view of the box it scrolls in (the panel, the sheet or the
 * page), or the focus has entered that box, so Tab reaches what the element holds before it is scrolled to; from then
 * on it stays true, and it is true at once without an observer.
 */
export function useSeen(ref: RefObject<HTMLElement | null>): boolean {
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const element = ref.current;
    if (seen || element === null || typeof IntersectionObserver === "undefined") return;
    const root = scrollParent(element);
    const box = root ?? document;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        setSeen(true);
      },
      { root, rootMargin: AHEAD },
    );
    const focused = () => setSeen(true);
    observer.observe(element);
    box.addEventListener("focusin", focused);
    return () => {
      observer.disconnect();
      box.removeEventListener("focusin", focused);
    };
  }, [ref, seen]);
  return seen;
}
