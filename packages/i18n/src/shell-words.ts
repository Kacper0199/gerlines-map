import { type ShellWords, shellWordsFor } from "./copy-shell-words.ts";
import { useLocale } from "./react.ts";

export { type ShellWords, shellWordsFor } from "./copy-shell-words.ts";

export function useShellWords(): ShellWords {
  return shellWordsFor(useLocale());
}
