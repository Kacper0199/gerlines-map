import { useEffect, useRef, useState } from "react";

/** Characters a second the answer is written with at least; a longer backlog goes faster, so it never falls behind. */
const PACE = 90;
const CATCH_UP_S = 0.45;
const STEP_MAX_S = 0.1;

/** How far the text is shown after `seconds` more, given how much has arrived. */
export function nextReveal(shown: number, arrived: number, seconds: number): number {
  const elapsed = Math.min(seconds, STEP_MAX_S);
  const speed = Math.max(PACE, (arrived - shown) / CATCH_UP_S);
  return Math.min(arrived, shown + speed * elapsed);
}

/** The shown text ends with a whole word, so no word changes its line while it is being written. */
export function wordEnd(text: string, length: number): number {
  if (length >= text.length) return text.length;
  const cut = text.slice(0, Math.floor(length)).search(/\s\S*$/);
  return cut === -1 ? 0 : cut + 1;
}

function reducedMotion(): boolean {
  return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;
}

/**
 * The part of a streaming answer to show: phrases arrive in bursts and are written out at an even pace. An answer that
 * was complete when it was mounted, and every answer under reduced motion, shows at once. A withdrawn text is not a
 * start of the next one, so the writing begins again.
 */
export function useReveal(text: string, streaming: boolean): { text: string; settled: boolean } {
  const [animate] = useState(() => streaming && !reducedMotion());
  const [shown, setShown] = useState("");
  const length = useRef(0);
  const base = text.startsWith(shown) ? shown : "";
  const behind = animate && base.length < text.length;

  useEffect(() => {
    if (!behind) return;
    if (base === "") length.current = 0;
    let frame = 0;
    let last = performance.now();
    const step = (now: number) => {
      length.current = nextReveal(length.current, text.length, (now - last) / 1000);
      last = now;
      setShown(text.slice(0, wordEnd(text, length.current)));
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [behind, text, base]);

  if (!animate) return { text, settled: !streaming };
  return { text: base, settled: !streaming && !behind };
}
