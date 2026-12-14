// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HISTORY_KEY } from "./history-key.ts";

const KEPT = {
  id: "c-1",
  title: "What is leaving Köln Hbf right now?",
  updatedAt: 1,
  messages: [
    {
      id: "m-1",
      role: "user",
      parts: [{ type: "text", text: "What is leaving Köln Hbf right now?" }],
    },
  ],
};

function leaveBy(href: string) {
  const link = document.createElement("a");
  link.href = href;
  link.addEventListener("click", (event) => event.preventDefault());
  document.body.append(link);
  link.click();
  link.remove();
}

beforeEach(() => {
  vi.resetModules();
  history.replaceState(null, "", "/?replay=1&station=x");
  localStorage.clear();
});
afterEach(() => {
  document.body.replaceChildren();
});

/** The chat module loads the AI SDK anew after each module reset. */
const LOADS_CHAT = { timeout: 20_000 };

describe("the assistant after leaving for another page and coming back", () => {
  it("marks the page it leaves with the open conversation when the assistant is open", async () => {
    const { markOnLeave, noteOpenChat } = await import("./return-mark.ts");
    const { useSideStore } = await import("../state/side-store.ts");
    const stop = markOnLeave();
    useSideStore.setState({ side: "assistant" });
    noteOpenChat("c-1");
    const { keepSideFor } = await import("./screen/kept-side.ts");
    keepSideFor("station-1");
    leaveBy("/sources");
    expect(history.state).toMatchObject({ gerlinesAssistant: { chat: "c-1", kept: "station-1" } });
    stop();
  });

  it("leaves no mark from the Explore side, nor for a link that stays on the page", async () => {
    const { markOnLeave, noteOpenChat } = await import("./return-mark.ts");
    const { useSideStore } = await import("../state/side-store.ts");
    const stop = markOnLeave();
    noteOpenChat("c-1");
    leaveBy("/sources");
    expect(history.state).toBeNull();
    useSideStore.setState({ side: "assistant" });
    leaveBy("/?replay=1&station=y");
    expect(history.state).toBeNull();
    stop();
  });

  it(
    "opens the assistant with that conversation when the page starts again from the marked entry",
    LOADS_CHAT,
    async () => {
      localStorage.setItem(HISTORY_KEY, JSON.stringify([KEPT]));
      history.replaceState({ gerlinesAssistant: { chat: "c-1", kept: "station-1" } }, "");
      const { resumeMarked } = await import("./return-mark.ts");
      const { useSideStore } = await import("../state/side-store.ts");
      resumeMarked();
      expect(useSideStore.getState().side).toBe("assistant");
      const { sideKeptFor } = await import("./screen/kept-side.ts");
      expect(sideKeptFor("station-1")).toBe(true);
      const { useConversations } = await import("./chat/conversations.ts");
      expect(useConversations.getState().chat.id).toBe("c-1");
      expect(useConversations.getState().chat.messages).toHaveLength(1);
    },
  );

  it("clears the mark once it opened the assistant, so a later reload or Back starts as before", async () => {
    history.replaceState({ other: 1, gerlinesAssistant: { chat: "c-1", kept: null } }, "");
    const { resumeMarked } = await import("./return-mark.ts");
    resumeMarked();
    expect(history.state).toEqual({ other: 1 });
    const { useSideStore } = await import("../state/side-store.ts");
    useSideStore.setState({ side: "explore" });
    resumeMarked();
    expect(useSideStore.getState().side).toBe("explore");
  });

  it("starts as before without a mark", LOADS_CHAT, async () => {
    localStorage.setItem(HISTORY_KEY, JSON.stringify([KEPT]));
    const { resumeMarked } = await import("./return-mark.ts");
    const { useSideStore } = await import("../state/side-store.ts");
    resumeMarked();
    expect(useSideStore.getState().side).toBe("explore");
    const { useConversations } = await import("./chat/conversations.ts");
    expect(useConversations.getState().chat.id).not.toBe("c-1");
  });
});
