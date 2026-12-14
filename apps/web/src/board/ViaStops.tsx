import type { BoardCopy } from "@gerlines/i18n/board";
import { cn } from "@gerlines/ui";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";

const ELLIPSIS = "\u2026";

function onFirstLine(box: DOMRect, node: Element): boolean {
  return node.getBoundingClientRect().top - box.top < box.height / 2;
}

/** One step of the measure: where the first name falls off the line, then one name less while the ellipsis does. */
function nextCut(element: HTMLElement, cut: number | null): number | null {
  const line = element.getBoundingClientRect();
  if (line.height === 0) return cut;
  if (cut === null) {
    const first = [...element.querySelectorAll("[data-via-stop]")].findIndex(
      (name) => !onFirstLine(line, name),
    );
    return first >= 0 ? first : null;
  }
  const more = element.querySelector("[data-via-more]");
  return more && cut > 0 && !onFirstLine(line, more) ? cut - 1 : cut;
}

/**
 * Keeps the names on the visible line apart from the ones cut: null while every name fits or before it was measured,
 * else how many names stand before the ellipsis. Measured again when the width, the rendered names (the language's
 * prefix with them) or the loaded fonts change, and only then and while it settles.
 */
function useCut(box: RefObject<HTMLSpanElement | null>, names: readonly string[]) {
  const [cut, setCut] = useState<number | null>(null);
  const [width, setWidth] = useState(0);
  const [fonts, setFonts] = useState(0);
  const measured = useRef<string | null>(null);
  const present = names.length > 0;
  useLayoutEffect(() => {
    if (!present) return;
    const element = box.current;
    if (!element) return;
    let live = true;
    void document.fonts?.ready.then(() => {
      if (live) setFonts((count) => count + 1);
    });
    const observer =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => setWidth(element.clientWidth))
        : null;
    observer?.observe(element);
    return () => {
      live = false;
      observer?.disconnect();
    };
  }, [box, present]);
  const key = `${width}\n${fonts}\n${names.join("\n")}`;
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const fresh = measured.current !== key;
    measured.current = key;
    if (fresh && cut !== null) setCut(null);
    else {
      const next = nextCut(element, cut);
      if (next !== cut) setCut(next);
    }
  }, [box, key, cut]);
  return cut;
}

/**
 * The stops on the way on one line, whole names only. Each name after the first carries the comma in front of it, and
 * the names wrap into a line that is out of sight, so the line always ends on a whole name. When names are cut, an
 * ellipsis follows the last whole name on the line; the cut names stay after it, out of sight, for a screen reader.
 * When not even the first name fits with the ellipsis, a full-width gap moves every name out of sight and the line
 * stays empty rather than showing via and an ellipsis.
 * The empty first item keeps a name that does not fit from being forced onto the visible line and cut.
 */
export function ViaStops({
  stops,
  copy,
  className,
}: {
  stops: readonly string[];
  copy: BoardCopy;
  /** Sets the font size and the line height; the box is one line of it. */
  className: string;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const [first, ...rest] = stops;
  const names = first === undefined ? [] : [copy.via(first), ...rest.map((stop) => `, ${stop}`)];
  const cut = useCut(box, names);
  if (first === undefined) return <span className={cn("min-w-0 flex-1", className)} />;
  return (
    <span
      ref={box}
      data-slot="via-stops"
      className={cn("flex h-[1lh] min-w-0 flex-1 flex-wrap overflow-hidden", className)}
    >
      <span aria-hidden="true" className="h-[1lh] w-0" />
      {cut === 0 ? <span data-via-none="" aria-hidden="true" className="basis-full" /> : null}
      {names.map((name, index) => (
        <ViaName
          key={stops[index]}
          name={name}
          more={cut === index && index > 0 ? ` ${ELLIPSIS}` : null}
        />
      ))}
    </span>
  );
}

function ViaName({ name, more }: { name: string; more: string | null }) {
  return (
    <>
      {more === null ? null : (
        <span data-via-more="" aria-hidden="true" className="whitespace-pre">
          {more}
        </span>
      )}
      <span data-via-stop="" className="whitespace-pre">
        {name}
      </span>
    </>
  );
}
