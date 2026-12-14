const ROW_BREAK = /;\s+|(?<=[\p{Ll}\p{N}%)]\.)\s+(?=\p{Lu})/u;
const ISO_DAY = /\b(\d{4}-\d{2}-\d{2})\b/g;
const HYPHEN_MINUS = /(^|[\s(])-(?=\d)/g;

/**
 * A registry paragraph as short rows: one per sentence and per clause after a semicolon, each a sentence of its own
 * that starts with a capital and ends with its stop.
 */
export function reportRows(text: string): string[] {
  return text
    .split(ROW_BREAK)
    .map((row) => row.trim())
    .filter((row) => row.length > 0)
    .map((row) => {
      const sentence = row.charAt(0).toUpperCase() + row.slice(1);
      return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
    });
}

/** Registry text as a reader takes it in: whole ISO dates as days and a minus before a number as a minus sign. */
export function readableReport(text: string, day: (iso: string) => string): string {
  return text.replace(ISO_DAY, (iso) => day(iso)).replace(HYPHEN_MINUS, "$1−");
}
