import { type AssistantCopy, assistantCopyFor } from "./copy-assistant.ts";
import { useLocale } from "./react.ts";

export { type AssistantCopy, assistantCopyFor } from "./copy-assistant.ts";

export function useAssistantCopy(): AssistantCopy {
  return assistantCopyFor(useLocale());
}
