import { useEffect, useLayoutEffect, useRef, useState } from "react";

export const COUNT_UP_MS = 900;

/** The number shown `elapsed` ms into the count: an ease-out from zero that lands exactly on the target. */
export function countAt(target: number, elapsed: number, duration = COUNT_UP_MS): number {
  if (elapsed >= duration || duration <= 0) return target;
  const progress = Math.max(0, elapsed) / duration;
  return Math.round(target * (1 - (1 - progress) ** 3));
}

function reducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

let counted = false;

/** For tests: the count runs once per page load. */
export function resetCountUp(): void {
  counted = false;
}

/**
 * Counts up to the first known value once per visit, then follows the value without motion. Null stays null (the count
 * is not known yet), and reduced motion shows the value at once.
 */
export function useCountUp(value: number | null): number | null {
  const [shown, setShown] = useState<number | null>(null);
  const run = useRef({ started: false, frame: 0, target: 0 });
  useLayoutEffect(() => {
    if (value === null) return;
    const state = run.current;
    state.target = value;
    if (state.started || counted) return;
    state.started = true;
    counted = true;
    if (reducedMotion() || typeof requestAnimationFrame !== "function") return;
    const begun = performance.now();
    const step = (now: number) => {
      const elapsed = now - begun;
      if (elapsed >= COUNT_UP_MS) {
        setShown(null);
        return;
      }
      setShown(countAt(state.target, elapsed));
      state.frame = requestAnimationFrame(step);
    };
    setShown(0);
    state.frame = requestAnimationFrame(step);
  }, [value]);
  useEffect(() => {
    const state = run.current;
    return () => cancelAnimationFrame(state.frame);
  }, []);
  if (value === null) return null;
  return shown === null ? value : Math.min(shown, value);
}
