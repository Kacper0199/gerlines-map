import { type LinesCopy, linesCopyFor } from "./copy-lines.ts";
import { useLocale } from "./react.ts";

export { type LinesCopy, linesCopyFor } from "./copy-lines.ts";

export function useLinesCopy(): LinesCopy {
  return linesCopyFor(useLocale());
}
