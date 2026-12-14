import type { UIMessage, UIMessageChunk } from "ai";
import type { z } from "zod";
import {
  type AssistantDataParts,
  DATA_PARTS,
  type DataPartName,
  type MessageMetadata,
} from "./parts.ts";

/** The message type of the chat hook: `useChat<AssistantUIMessage>()`. */
export type AssistantUIMessage = UIMessage<MessageMetadata, AssistantDataParts>;
export type AssistantChunk = UIMessageChunk<MessageMetadata, AssistantDataParts>;
export type AssistantPart = AssistantUIMessage["parts"][number];

export type DataPartOf<Name extends DataPartName> = Extract<
  AssistantPart,
  { type: `data-${Name}` }
>;

export function isDataPart<Name extends DataPartName>(
  part: { readonly type: string },
  name: Name,
): part is DataPartOf<Name> {
  return part.type === `data-${name}`;
}

/** The data of a part checked against its schema; undefined for a part this contract does not know or accept. */
export function parseDataPart<Name extends DataPartName>(
  part: { readonly type: string; readonly data?: unknown },
  name: Name,
): AssistantDataParts[Name] | undefined {
  if (part.type !== `data-${name}`) return undefined;
  const schema = DATA_PARTS[name] as unknown as z.ZodType<AssistantDataParts[Name]>;
  const parsed = schema.safeParse(part.data);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The answer text a person sees: the text parts after the last withdrawal, joined. The offsets of
 * the facts part count into this text.
 */
export function visibleText(parts: readonly { readonly type: string; readonly text?: string }[]) {
  let from = 0;
  parts.forEach((part, index) => {
    if (part.type === "data-withdraw") from = index + 1;
  });
  return parts
    .slice(from)
    .flatMap((part) => (part.type === "text" && typeof part.text === "string" ? [part.text] : []))
    .join("");
}
