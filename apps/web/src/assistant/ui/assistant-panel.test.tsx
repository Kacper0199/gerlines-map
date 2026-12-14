// @vitest-environment happy-dom
import { ASSISTANT_PATHS, type Capabilities, ERROR_STATUS } from "@gerlines/assistant-contract";
import {
  EXAMPLE_HEADERS,
  EXAMPLES,
  type ExampleStream,
  exampleResponse,
  sseEvents,
} from "@gerlines/assistant-contract/examples";
import { changeLocale } from "@gerlines/i18n";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axeViolations } from "../../../test/helpers/axe.ts";
import { boundForPanels } from "../../../test/helpers/load.ts";
import { useSideStore } from "../../state/side-store.ts";
import { initialState, useAppStore } from "../../state/store.ts";
import { AssistantPanel } from "../AssistantPanel.tsx";
import { useCapabilities } from "../chat/capabilities.ts";
import { useConversations } from "../chat/conversations.ts";
import { showSources } from "../chat/object-view.ts";
import { HISTORY_KEY } from "../history-key.ts";

boundForPanels();

const QUESTION = "How punctual were trains in Germany today?";

function capabilities(patch: Partial<Capabilities> = {}): Capabilities {
  return {
    version: 1,
    mode: "live",
    offReason: null,
    freeText: true,
    locale: "en",
    languages: ["en", "de", "pl"],
    note: null,
    limits: { questionMaxChars: 60, messagesMax: 40, questionsPerSession: 30 },
    suggestions: [
      { id: "station-today", text: "How punctual is Köln Hbf?", needs: null, recorded: true },
      { id: "network-today", text: QUESTION, needs: null, recorded: true },
    ],
    ...patch,
  };
}

const requests: Record<string, unknown>[] = [];

/** The first `sent` events of an example, then nothing until the request is aborted: an answer still running. */
function heldResponse(
  example: ExampleStream,
  sent: number,
  signal: AbortSignal | undefined,
): Response {
  const events = sseEvents(example.chunks).slice(0, sent);
  const encoder = new TextEncoder();
  const aborted = new Promise<void>((resolve) =>
    signal?.addEventListener("abort", () => resolve(), { once: true }),
  );
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = events.shift();
      if (next !== undefined) {
        controller.enqueue(encoder.encode(next));
        return;
      }
      await aborted;
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: EXAMPLE_HEADERS });
}

function answer(
  options: { readonly example?: string; readonly holdAfter?: number },
  signal: AbortSignal | undefined,
): Response {
  const example = EXAMPLES[options.example ?? "out-of-scope.en"] as ExampleStream;
  if (options.holdAfter !== undefined) return heldResponse(example, options.holdAfter, signal);
  return exampleResponse(example, signal ? { signal } : {});
}

function serve(options: {
  readonly held?: Capabilities | null;
  readonly example?: string;
  readonly refuse?: keyof typeof ERROR_STATUS;
  readonly holdAfter?: number;
}) {
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (String(input).startsWith(ASSISTANT_PATHS.capabilities)) {
      return options.held === null
        ? new Response(null, { status: 502 })
        : Response.json(options.held ?? capabilities());
    }
    if (String(input) !== ASSISTANT_PATHS.chat) return new Response(null, { status: 503 });
    requests.push(JSON.parse(String(init?.body)));
    if (options.refuse) {
      const error = { code: options.refuse, retryAfterSeconds: null };
      return Response.json({ error }, { status: ERROR_STATUS[options.refuse] });
    }
    return answer(options, init?.signal ?? undefined);
  });
}

async function readyField(): Promise<HTMLElement> {
  return waitFor(() => {
    const field = screen.getByLabelText("Your question");
    expect(field.hasAttribute("disabled")).toBe(false);
    return field;
  });
}

async function openPanel() {
  const user = userEvent.setup();
  render(<AssistantPanel />);
  return { user, field: await readyField() };
}

beforeEach(async () => {
  await changeLocale("en");
  useAppStore.setState(initialState());
  useSideStore.getState().setSide("assistant");
  useCapabilities.setState({ state: { status: "loading" } });
  window.localStorage.removeItem(HISTORY_KEY);
  useConversations.getState().clear();
  requests.length = 0;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("assistant panel", () => {
  it("asks with Enter, shows the question and the answer, and keeps the conversation", async () => {
    serve({ example: "network-today.de" });
    const { user, field } = await openPanel();
    await user.type(field, "How late{Shift>}{Enter}{/Shift}are trains?{Enter}");
    expect(await screen.findByRole("button", { name: "Copy the answer" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: /How late\s*are trains/ })).toBeTruthy();
    expect(requests[0]).toMatchObject({ locale: "en", context: { colourMode: "category" } });
    expect(requests[0]?.session).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(JSON.parse(window.localStorage.getItem(HISTORY_KEY) ?? "[]")).toHaveLength(1);
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it("sends a suggested question with its id, also when it is answered again", async () => {
    serve({ example: "network-today.de" });
    const { user } = await openPanel();
    await user.click(await screen.findByRole("button", { name: QUESTION }));
    await user.click(await screen.findByRole("button", { name: "Answer again" }));
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests.map((request) => request.questionId)).toEqual([
      "network-today",
      "network-today",
    ]);
  });

  it("stops a running answer with Escape and says so", async () => {
    serve({ example: "station-today.en", holdAfter: 4 });
    const { user, field } = await openPanel();
    await user.type(field, "Köln?{Enter}");
    await screen.findByRole("button", { name: "Stop the answer" });
    await waitFor(() =>
      expect(document.querySelector("[data-slot=chat-step-label]")?.textContent).toBe(
        "Looking up Köln Hbf",
      ),
    );
    await user.keyboard("{Escape}");
    expect(await screen.findByText("The answer was stopped")).toBeTruthy();
    expect(useSideStore.getState().side).toBe("assistant");
  });

  it("refuses a question that is too long before sending it", async () => {
    serve({});
    const { user, field } = await openPanel();
    await user.type(field, `${"a".repeat(65)}{Enter}`);
    expect(screen.getByText("5 characters too long")).toBeTruthy();
    expect(requests).toHaveLength(0);
  });

  it("words a refusal and offers a retry only where it can help", async () => {
    serve({ refuse: "session_limit" });
    const { user, field } = await openPanel();
    await user.type(field, "Hello?{Enter}");
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("This visit has reached its limit of questions")).toBeTruthy();
    expect(within(alert).queryByRole("button")).toBeNull();
  });

  it("asks a prepared question typed in free words when the service has no model, with no list of them", async () => {
    serve({
      held: capabilities({ mode: "recorded", freeText: false }),
      example: "network-today.de",
    });
    const { user, field } = await openPanel();
    expect(field.getAttribute("placeholder")).toBe("Ask AI");
    expect(screen.queryByRole("button", { name: QUESTION })).toBeNull();
    expect(screen.queryByRole("listbox")).toBeNull();
    await user.click(screen.getByRole("button", { name: "About these answers" }));
    expect(
      screen.getByText("Without a language model, only a few prepared questions get an answer."),
    ).toBeTruthy();
    await user.type(field, "how punctual were trains in germany today{Enter}");
    await waitFor(() => expect(requests[0]?.questionId).toBe("network-today"));
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it("answers a question it has nothing prepared for in two short sentences, not as a recording", async () => {
    serve({
      held: capabilities({ mode: "recorded", freeText: false }),
      example: "recorded-only.de",
    });
    const { user, field } = await openPanel();
    await user.type(field, "Which trains run to Leipzig tomorrow?{Enter}");
    const reply = await screen.findByText(
      "No answer to this question yet. Without a language model, only a few prepared questions get an answer.",
    );
    expect(reply.getAttribute("data-notice")).toBe("recorded_only");
    expect(requests[0]?.questionId).toBeUndefined();
    expect(screen.queryByText("Recorded answer")).toBeNull();
  });

  it("offers only follow-ups that have a recorded answer in recorded mode", async () => {
    const listed = capabilities({ mode: "recorded", freeText: false });
    const only = listed.suggestions.filter((item) => item.id === "station-today");
    serve({ held: { ...listed, suggestions: only }, example: "station-today.en" });
    const { user, field } = await openPanel();
    await user.type(field, "How punctual is Köln Hbf?{Enter}");
    await waitFor(() => expect(requests[0]?.questionId).toBe("station-today"));
    await screen.findByRole("button", { name: "Copy the answer" });
    expect(screen.queryByRole("heading", { name: "Ask next" })).toBeNull();
    expect(screen.queryByRole("button", { name: QUESTION })).toBeNull();
  });

  it("shows the field while the assistant loads, disabled, with the suggestions held in place", async () => {
    vi.stubGlobal("fetch", () => new Promise<Response>(() => undefined));
    render(<AssistantPanel />);
    const field = await screen.findByLabelText("Your question");
    expect(field.hasAttribute("disabled")).toBe(true);
    expect(document.querySelectorAll("[data-slot=chat-pill-skeleton]")).toHaveLength(3);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows an unreachable service as one quiet line with a way to try again", async () => {
    serve({ held: null });
    const user = userEvent.setup();
    render(<AssistantPanel />);
    const line = await screen.findByText("The assistant is not reachable");
    expect(line.closest("[data-slot=chat-offline]")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("Your question").hasAttribute("disabled")).toBe(true);
    serve({});
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await readyField()).toBeTruthy();
  });

  it("starts a new conversation and opens and deletes an earlier one", async () => {
    serve({});
    const { user, field } = await openPanel();
    await user.type(field, "First?{Enter}");
    await screen.findByRole("button", { name: "Copy the answer" });
    await user.click(screen.getByRole("button", { name: "Start a new conversation" }));
    expect(screen.queryByRole("heading", { name: /First/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Earlier conversations" }));
    await user.click(screen.getByRole("button", { name: /^First\?/ }));
    expect(await screen.findByRole("button", { name: "Copy the answer" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Earlier conversations" }));
    await user.click(screen.getByRole("button", { name: "Delete First?" }));
    expect(screen.getByText("No earlier conversations in this browser")).toBeTruthy();
    expect(window.localStorage.getItem(HISTORY_KEY)).toBeNull();
  });

  it("hides the chat header under an object view and closes the view for another conversation", async () => {
    serve({});
    const { user, field } = await openPanel();
    await user.type(field, "First?{Enter}");
    await screen.findByRole("button", { name: "Copy the answer" });
    const sources = { items: [], dataTimes: [], text: "" };
    act(() => showSources(sources, null));
    expect(document.querySelector("[data-slot=chat-object-view]")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Earlier conversations" })).toBeNull();
    act(() => useConversations.getState().start());
    expect(document.querySelector("[data-slot=chat-object-view]")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Earlier conversations" }));
    await user.click(screen.getByRole("button", { name: /^First\?/ }));
    act(() => showSources(sources, null));
    await user.click(screen.getByRole("button", { name: "Conversation" }));
    await user.click(screen.getByRole("button", { name: "Earlier conversations" }));
    expect(document.querySelector("[data-slot=chat-object-view]")).toBeNull();
  });

  it("reaches the search with the slash key, but not while typing", async () => {
    serve({});
    const { user, field } = await openPanel();
    await user.type(field, "/");
    expect(useSideStore.getState().side).toBe("assistant");
    act(() => field.blur());
    await user.keyboard("/");
    expect(useSideStore.getState().side).toBe("explore");
  });
});
