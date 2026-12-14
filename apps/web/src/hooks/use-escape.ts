import { createContext, useContext, useEffect, useLayoutEffect, useRef } from "react";

type EscapeHandler = (event: KeyboardEvent) => void;
/** Takes the key before any panel does and says whether it did. */
type EscapeTaker = (event: KeyboardEvent) => boolean;

const layers: { current: EscapeHandler }[] = [];
const takers: { current: EscapeTaker }[] = [];

function onKey(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  if (event.isComposing || event.keyCode === 229) return;
  for (const taker of [...takers]) {
    if (taker.current(event)) return;
  }
  layers.at(-1)?.current(event);
}

function listening(): boolean {
  return layers.length + takers.length > 0;
}

function join<T>(list: T[], entry: T): () => void {
  if (!listening()) window.addEventListener("keydown", onKey);
  list.push(entry);
  return () => {
    const index = list.indexOf(entry);
    if (index >= 0) list.splice(index, 1);
    if (!listening()) window.removeEventListener("keydown", onKey);
  };
}

function useLatest<T>(value: T): { current: T } {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

const HiddenContext = createContext(false);

/** Marks a part of the page that is out of sight (Explore behind the assistant): its panels take no Escape. */
export const EscapeHidden = HiddenContext.Provider;

/**
 * Escape closes one layer at a time (DESIGN.md, Accessibility). Every panel in sight that closes on Escape joins one
 * stack in the order it opened, and a key that no popup, list or field has used goes to the newest only. The handler
 * holds the panel's own guard, such as a search field that still holds text.
 */
export function useEscape(onEscape: EscapeHandler, enabled = true): void {
  const handler = useLatest(onEscape);
  const hidden = useContext(HiddenContext);
  const active = enabled && !hidden;
  useEffect(() => (active ? join(layers, handler) : undefined), [active, handler]);
}

/** A layer above every panel, in sight or not, such as Follow: it sees the key first and keeps it when it acts. */
export function useEscapeFirst(take: EscapeTaker): void {
  const taker = useLatest(take);
  useEffect(() => join(takers, taker), [taker]);
}
