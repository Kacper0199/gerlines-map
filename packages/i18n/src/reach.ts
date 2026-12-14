import { type ReachCopy, reachCopyFor } from "./copy-reach.ts";
import { useLocale } from "./react.ts";

export { type ReachCopy, reachCopyFor } from "./copy-reach.ts";

export function useReachCopy(): ReachCopy {
  return reachCopyFor(useLocale());
}
