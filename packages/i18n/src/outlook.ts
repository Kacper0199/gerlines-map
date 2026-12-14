import { type OutlookPageCopy, outlookCopyFor } from "./copy-outlook.ts";
import { useLocale } from "./react.ts";

export { type OutlookCopy, type OutlookPageCopy, outlookCopyFor } from "./copy-outlook.ts";

export function useOutlookCopy(): OutlookPageCopy {
  return outlookCopyFor(useLocale());
}
