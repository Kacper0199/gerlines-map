import { type BoardCopy, boardCopyFor } from "./copy-board.ts";
import { useLocale } from "./react.ts";

export { type BoardCopy, boardCopyFor } from "./copy-board.ts";

export function useBoardCopy(): BoardCopy {
  return boardCopyFor(useLocale());
}
