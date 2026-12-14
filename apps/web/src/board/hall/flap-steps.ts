/** The flaps of one position in the order they fall, as on a split-flap display. */
const DRUM = " 0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-:.";

/** More flaps than this would hold up reading; the drum then skips ahead. */
export const FLAPS_MAX = 5;

/**
 * The characters a position falls through from one to another, the last one included. A character that is not on the
 * drum falls in one step.
 */
export function flapSteps(from: string, to: string): string[] {
  if (from === to) return [];
  const start = DRUM.indexOf(from);
  const end = DRUM.indexOf(to);
  if (start === -1 || end === -1) return [to];
  const distance = (end - start + DRUM.length) % DRUM.length;
  const count = Math.min(distance, FLAPS_MAX);
  return Array.from({ length: count }, (_, index) => {
    const back = count - 1 - index;
    return DRUM[(end - back + DRUM.length) % DRUM.length] ?? to;
  });
}

/** A text set into a fixed number of positions, to the right or the left; what is too long keeps its start. */
export function positionsOf(text: string, length: number, align: "left" | "right"): string[] {
  const cut = text.slice(0, length);
  const padded = align === "left" ? cut.padEnd(length) : cut.padStart(length);
  return [...padded];
}
