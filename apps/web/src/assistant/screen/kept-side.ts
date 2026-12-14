import { tripOfSelection } from "./selection.ts";

let kept: string | null = null;

/**
 * Names the train, station or panel the assistant put on the map itself. Its card must not push the conversation away,
 * so the shell keeps the assistant side for it; the trace of the action offers the card.
 */
export function keepSideFor(subject: string | null): void {
  kept = subject;
}

/** The subject whose card keeps the assistant side, if any. */
export function keptSubject(): string | null {
  return kept;
}

/** Whether the card of `subject` opened through the assistant; any other card ends the exception. */
export function sideKeptFor(subject: string): boolean {
  if (kept === null) return false;
  if (subject === kept || tripOfSelection(subject) === kept) return true;
  kept = null;
  return false;
}
