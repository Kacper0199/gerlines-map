const SAMPLE_PX = 100;
const TEXTS_KEPT = 4096;

/**
 * How wide a text is drawn in a face, as a share of the text size: the sum of its letters' advances, as the text layer lays
 * them out. Null where no canvas measures, so the caller keeps its own estimate.
 */
export function textShareMeter(family: string, weight: number): ((text: string) => number) | null {
  if (typeof document === "undefined") return null;
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return null;
  context.font = `${weight} ${SAMPLE_PX}px ${family}`;
  if (!(context.measureText("M").width > 0)) return null;
  const letters = new Map<string, number>();
  const texts = new Map<string, number>();
  return (text) => {
    const known = texts.get(text);
    if (known !== undefined) return known;
    let share = 0;
    for (const letter of text) {
      let advance = letters.get(letter);
      if (advance === undefined) {
        advance = context.measureText(letter).width / SAMPLE_PX;
        letters.set(letter, advance);
      }
      share += advance;
    }
    if (texts.size >= TEXTS_KEPT) texts.clear();
    texts.set(text, share);
    return share;
  };
}
