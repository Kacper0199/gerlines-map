import { cn } from "@gerlines/ui";
import { memo, useEffect, useRef, useState } from "react";
import { flapSteps, positionsOf } from "./flap-steps.ts";

/** One flap falls in this time; `gl-flap-top` and `gl-flap-bottom` in app.css take half of it each. */
const FLAP_MS = 90;

const stillMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Walks from the character shown to the wanted one, flap by flap, after `delayMs`. */
function useFalling(wanted: string, delayMs: number) {
  const [pair, setPair] = useState({ old: " ", now: stillMotion() ? wanted : " " });
  const shown = useRef(pair.now);
  useEffect(() => {
    const steps = stillMotion() ? [wanted] : flapSteps(shown.current, wanted);
    const fall = (next: string | undefined) => {
      if (next === undefined || next === shown.current) return;
      const old = shown.current;
      shown.current = next;
      setPair({ old, now: next });
    };
    const timers = steps.map((step, index) =>
      setTimeout(() => fall(step), delayMs + index * FLAP_MS),
    );
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [wanted, delayMs]);
  return pair;
}

function Half({
  char,
  side,
  className,
}: {
  char: string;
  side: "top" | "bottom";
  className?: string;
}) {
  return (
    <span
      className={cn(
        "absolute inset-x-0 h-1/2 overflow-hidden bg-(--flap)",
        side === "top"
          ? "top-0 origin-bottom rounded-t-[0.12em]"
          : "bottom-0 origin-top rounded-b-[0.12em]",
        className,
      )}
    >
      <span
        className={cn(
          "absolute inset-x-0 grid h-[200%] place-items-center",
          side === "top" ? "top-0" : "bottom-0",
        )}
      >
        <span className={char === "-" ? "-translate-y-[0.02em]" : "-translate-y-[0.025em]"}>
          {char}
        </span>
      </span>
    </span>
  );
}

const Flap = memo(function Flap({ char, delayMs }: { char: string; delayMs: number }) {
  const { old, now } = useFalling(char, delayMs);
  return (
    <span
      data-flap=""
      className="relative block h-[1.36em] w-[0.74em] leading-none [perspective:4em]"
    >
      <Half char={now} side="top" />
      <Half char={old} side="bottom" />
      <Half key={`${old}${now}b`} char={now} side="bottom" className="gl-flap-bottom" />
      <Half key={`${old}${now}t`} char={old} side="top" className="gl-flap-top" />
      <span className="absolute inset-x-0 top-1/2 h-px bg-(--flap-gap)" />
    </span>
  );
});

/**
 * A short text on split flaps: when it changes, each position falls through the characters between, so a new time or
 * platform is seen from across the hall. Screen readers get the plain text; under reduced motion it changes at once.
 */
export function FlapText({
  text,
  length,
  align = "left",
  delayMs = 0,
  className,
}: {
  text: string;
  length: number;
  align?: "left" | "right";
  delayMs?: number;
  className?: string;
}) {
  return (
    <span className={cn("num flex", className)}>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true" className="flex gap-[0.07em] tracking-normal">
        {positionsOf(text, length, align).map((char, index) =>
          char === ":" ? (
            <span key={index} className="grid w-[0.36em] place-items-center leading-none">
              <span className="-mx-[0.2em]">:</span>
            </span>
          ) : (
            <Flap key={index} char={char} delayMs={delayMs + index * 35} />
          ),
        )}
      </span>
    </span>
  );
}
