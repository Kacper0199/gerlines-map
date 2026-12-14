import type { AssistantUIMessage } from "@gerlines/assistant-contract";
import { describe, expect, it } from "vitest";
import { fetchCapabilities } from "./capabilities.ts";
import { instantOf } from "./context.ts";
import { canRetry, failureOf } from "./errors.ts";
import {
  CONVERSATIONS_MAX,
  type Conversation,
  readHistory,
  titleOf,
  withConversation,
  writeHistory,
} from "./history.ts";
import { nextReveal, wordEnd } from "./reveal.ts";
import { askable, type Suggestion } from "./suggestions.ts";
import { sentMessages } from "./transport.ts";

function message(id: string, role: "user" | "assistant" = "user"): AssistantUIMessage {
  return { id, role, parts: [{ type: "text", text: id }] };
}

function conversation(id: string, updatedAt: number): Conversation {
  return { id, title: id, updatedAt, messages: [message(id)] };
}

function storage(limit = Number.POSITIVE_INFINITY) {
  const held = new Map<string, string>();
  return {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (value.length > limit) throw new Error("quota");
      held.set(key, value);
    },
    removeItem: (key: string) => void held.delete(key),
  };
}

describe("history", () => {
  it("keeps the newest conversations, newest first, and reads them back", () => {
    const store = storage();
    const many = Array.from({ length: 25 }, (_, index) => conversation(`c${index}`, index));
    writeHistory(many, store);
    const back = readHistory(store);
    expect(back).toHaveLength(CONVERSATIONS_MAX);
    expect(back[0]?.id).toBe("c24");
  });

  it("drops the oldest while the browser refuses the size", () => {
    const kept = writeHistory([conversation("a", 1), conversation("b", 2)], storage(140));
    expect(kept.map(({ id }) => id)).toEqual(["b"]);
  });

  it("reads nothing from text it did not write", () => {
    const store = storage();
    store.setItem("gerlines.assistant.conversations", "{broken");
    expect(readHistory(store)).toEqual([]);
    store.setItem("gerlines.assistant.conversations", '[{"id":1}]');
    expect(readHistory(store)).toEqual([]);
  });

  it("replaces a conversation and shortens a long title", () => {
    const next = withConversation([conversation("a", 1)], conversation("a", 2));
    expect(next.map(({ updatedAt }) => updatedAt)).toEqual([2]);
    expect(titleOf(`Why\n ${"x".repeat(200)}`)).toHaveLength(80);
  });
});

describe("suggestions", () => {
  const all: Suggestion[] = [
    { id: "network", text: "Wie pünktlich waren die Züge?", needs: null, recorded: true },
    { id: "train", text: "How late is this train?", needs: "train", recorded: true },
    { id: "free", text: "Any question", needs: null, recorded: false },
  ];

  it("puts questions about the selected train first and hides them without one", () => {
    expect(askable(all, "train", false).map(({ id }) => id)).toEqual(["train", "network", "free"]);
    expect(askable(all, null, true).map(({ id }) => id)).toEqual(["network"]);
  });
});

describe("errors", () => {
  it("reads the code of a refusal and calls anything else a lost connection", () => {
    const body = JSON.stringify({ error: { code: "rate_limited", retryAfterSeconds: 20 } });
    expect(failureOf(new Error(body))).toEqual({ code: "rate_limited", retryAfterSeconds: 20 });
    expect(failureOf(new TypeError("Failed to fetch")).code).toBe("network");
    expect(canRetry("rate_limited")).toBe(true);
    expect(canRetry("session_limit")).toBe(false);
  });

  it("treats an answer that is not the service's as an unreachable service", async () => {
    const page = async () => new Response("<html></html>", { status: 200 });
    expect(await fetchCapabilities("en", page)).toEqual({ status: "error" });
  });
});

describe("request", () => {
  it("sends at most forty messages and starts with a question", () => {
    const messages = Array.from({ length: 61 }, (_, index) =>
      message(`m${index}`, index % 2 === 0 ? "user" : "assistant"),
    );
    const sent = sentMessages(messages);
    expect(sent.length).toBeLessThanOrEqual(40);
    expect(sent[0]?.role).toBe("user");
    expect(sent.at(-1)?.id).toBe("m60");
  });

  it("writes instants in whole seconds", () => {
    expect(instantOf(Date.UTC(2026, 9, 25, 16, 0, 0, 750))).toBe("2026-10-25T16:00:00Z");
  });
});

describe("writing pace", () => {
  it("writes evenly, catches up with a long backlog and never runs ahead", () => {
    expect(nextReveal(0, 20, 0.05)).toBeCloseTo(4.5);
    expect(nextReveal(0, 900, 0.05)).toBeCloseTo(100);
    expect(nextReveal(19, 20, 0.1)).toBe(20);
  });

  it("stops at the end of a whole word", () => {
    expect(wordEnd("ICE 619 to", 6)).toBe(4);
    expect(wordEnd("ICE 619 to", 2)).toBe(0);
    expect(wordEnd("ICE 619 to", 10)).toBe(10);
  });
});
