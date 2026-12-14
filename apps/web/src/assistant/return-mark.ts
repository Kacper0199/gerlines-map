import { useSideStore } from "../state/side-store.ts";
import { keepSideFor, keptSubject } from "./screen/kept-side.ts";

const MARK = "gerlinesAssistant";

interface Mark {
  readonly chat: string | null;
  /** The train, station or panel the assistant opened, whose card keeps the assistant side. */
  readonly kept: string | null;
}

let openChat: string | null = null;
let resumedChat: string | null = null;

/** The conversation the assistant shows now, kept here so marking the page does not load the chat. */
export function noteOpenChat(id: string | null): void {
  openChat = id;
}

function markOf(state: unknown): Mark | null {
  if (typeof state !== "object" || state === null || !(MARK in state)) return null;
  const mark = (state as Record<string, unknown>)[MARK];
  if (typeof mark !== "object" || mark === null) return null;
  const { chat, kept } = mark as Record<string, unknown>;
  return {
    chat: typeof chat === "string" ? chat : null,
    kept: typeof kept === "string" ? kept : null,
  };
}

function mark(): void {
  if (useSideStore.getState().side !== "assistant") return;
  const state = typeof history.state === "object" && history.state !== null ? history.state : {};
  history.replaceState(
    { ...state, [MARK]: { chat: openChat, kept: keptSubject() } satisfies Mark },
    "",
  );
}

function leavesPage(event: MouseEvent): boolean {
  const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (!(link instanceof HTMLAnchorElement) || (link.target !== "" && link.target !== "_self")) {
    return false;
  }
  const url = new URL(link.href, location.href);
  return url.origin === location.origin && url.pathname !== location.pathname;
}

/**
 * Marks the history entry of the map with the open conversation as the reader leaves for another page of the site
 * (Sources, Privacy), so Back shows the assistant again: those pages load anew, and the map starts from its address,
 * which does not name the assistant. Written into the entry itself, nothing is kept in the browser's storage.
 */
export function markOnLeave(): () => void {
  const onClick = (event: MouseEvent) => {
    if (leavesPage(event)) mark();
  };
  document.addEventListener("click", onClick, true);
  window.addEventListener("pagehide", mark);
  return () => {
    document.removeEventListener("click", onClick, true);
    window.removeEventListener("pagehide", mark);
  };
}

/** At the start of the map: opens the assistant side again when the entry was marked as it was left, once. */
export function resumeMarked(): void {
  const found = markOf(history.state);
  if (!found) return;
  const { [MARK]: _used, ...rest } = history.state as Record<string, unknown>;
  history.replaceState(Object.keys(rest).length > 0 ? rest : null, "");
  resumedChat = found.chat;
  keepSideFor(found.kept);
  useSideStore.getState().setSide("assistant");
}

/** The conversation to open first, once: the one the marked entry names. */
export function takeResumedChat(): string | null {
  const chat = resumedChat;
  resumedChat = null;
  return chat;
}
