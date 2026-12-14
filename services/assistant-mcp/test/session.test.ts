import { randomUUID } from "node:crypto";
import {
  ApiClient,
  ErrorResult,
  IdLedger,
  LEDGER_MAX_ENTRIES,
  TOOLS,
  type ToolDefinition,
  type ToolResult,
} from "@gerlines/assistant-tools";
import { describe, expect, it } from "vitest";
import {
  BASE_URL,
  fixtureOf,
  type ReplayFetch,
  replayFetch,
} from "../../../packages/assistant-tools/test/conversation.ts";
import type { LogEvent } from "../src/log.ts";
import { DEFAULT_RATE_WAIT_SECONDS, RateGate } from "../src/rate-gate.ts";
import { BUSY_RETRY_SECONDS, Session } from "../src/session.ts";
import { memorySession } from "./sessions.ts";

function tool(name: string): ToolDefinition {
  const found = TOOLS.find((candidate) => candidate.name === name);
  if (!found) throw new Error(`no tool ${name}`);
  return found;
}

interface CountingFetch {
  (input: URL, init: RequestInit): Promise<Response>;
  readonly urls: string[];
  readonly signals: AbortSignal[];
}

/** A fetch that answers only when told to, and fails when its signal fires. */
function hangingFetch(): CountingFetch {
  const urls: string[] = [];
  const signals: AbortSignal[] = [];
  const fetch = (input: URL, init: RequestInit) => {
    urls.push(`${input.pathname}${input.search}`);
    const signal = init.signal as AbortSignal;
    signals.push(signal);
    return new Promise<Response>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  };
  return Object.assign(fetch, { urls, signals });
}

function answeringFetch(answer: (url: URL) => Response): CountingFetch {
  const urls: string[] = [];
  const fetch = async (input: URL) => {
    urls.push(`${input.pathname}${input.search}`);
    return answer(input);
  };
  return Object.assign(fetch, { urls, signals: [] });
}

/** The package's replay of recorded answers, counted like the other fetches here. */
function recorded(replayed: ReplayFetch): CountingFetch {
  return Object.assign((input: URL, init: RequestInit) => replayed(input, init), {
    urls: replayed.asked,
    signals: [],
  });
}

interface Made {
  readonly session: Session;
  readonly events: LogEvent[];
}

function session(
  fetch: CountingFetch,
  options: {
    gate?: RateGate;
    callTimeoutMs?: number;
    maxCallsInFlight?: number;
    ledger?: IdLedger;
  } = {},
): Made {
  const events: LogEvent[] = [];
  const made = new Session({
    id: randomUUID(),
    api: new ApiClient({ baseUrl: BASE_URL, fetch }),
    gate: options.gate ?? new RateGate(),
    callTimeoutMs: options.callTimeoutMs ?? 30_000,
    maxCallsInFlight: options.maxCallsInFlight ?? 4,
    log: (event) => events.push(event),
    ...(options.ledger ? { ledger: options.ledger } : {}),
  });
  return { session: made, events };
}

let requestId = 0;
function request(signal: AbortSignal = new AbortController().signal) {
  requestId += 1;
  return { id: requestId, signal };
}

function errorOf(result: ToolResult<unknown>) {
  if (result.ok) throw new Error(`expected an error, got a ${result.tool} result`);
  expect(ErrorResult.safeParse(result).success).toBe(true);
  return result.error;
}

async function settled(fetch: CountingFetch, count: number): Promise<void> {
  for (let i = 0; i < 100 && fetch.urls.length < count; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("calls in flight", () => {
  it("refuses a call beyond the cap before any request, as busy with a wait, and takes calls again once one ends", async () => {
    const fetch = hangingFetch();
    const { session: made } = session(fetch, { maxCallsInFlight: 2 });
    const first = new AbortController();
    const running = [
      made.call(tool("find"), { query: "Köln Hbf" }, request(first.signal)),
      made.call(tool("find"), { query: "Berlin" }, request()),
    ];
    await settled(fetch, 2);
    expect(made.callsRunning).toBe(2);
    const refused = errorOf(await made.call(tool("find"), { query: "Hamburg" }, request()));
    expect(refused).toMatchObject({
      code: "busy",
      retryable: true,
      retryAfterSeconds: BUSY_RETRY_SECONDS,
      httpStatus: null,
    });
    expect(fetch.urls).toHaveLength(2);
    first.abort();
    expect(errorOf(await (running[0] as Promise<ToolResult<unknown>>)).code).toBe("aborted");
    const again = made.call(tool("find"), { query: "Hamburg" }, request());
    await settled(fetch, 3);
    expect(fetch.urls).toHaveLength(3);
    made.close();
    expect(errorOf(await again).code).toBe("aborted");
    expect(errorOf(await (running[1] as Promise<ToolResult<unknown>>)).code).toBe("aborted");
  });
});

describe("deadline and cancellation", () => {
  it("ends a call that runs past its deadline as a retryable timeout and aborts its request", async () => {
    const fetch = hangingFetch();
    const { session: made } = session(fetch, { callTimeoutMs: 50 });
    const error = errorOf(await made.call(tool("data_status"), {}, request()));
    expect(error).toMatchObject({ code: "timeout", retryable: true });
    expect(fetch.signals.every((signal) => signal.aborted)).toBe(true);
  });

  it("ends a call the client cancels as aborted, not as a timeout", async () => {
    const fetch = hangingFetch();
    const { session: made } = session(fetch, { callTimeoutMs: 5_000 });
    const cancel = new AbortController();
    const pending = made.call(tool("find"), { query: "Köln Hbf" }, request(cancel.signal));
    await settled(fetch, 1);
    cancel.abort();
    expect(errorOf(await pending)).toMatchObject({ code: "aborted", retryable: false });
  });

  it("aborts the API request when an MCP client cancels its tools/call", async () => {
    const fetch = hangingFetch();
    const opened = await memorySession({ baseUrl: BASE_URL, fetch });
    try {
      const cancel = new AbortController();
      const pending = opened.client.callTool(
        { name: "find", arguments: { query: "Köln Hbf" } },
        { signal: cancel.signal },
      );
      await settled(fetch, 1);
      cancel.abort();
      await expect(pending).rejects.toThrow();
      for (let i = 0; i < 100 && !fetch.signals[0]?.aborted; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      expect(fetch.signals[0]?.aborted).toBe(true);
    } finally {
      await opened.close();
    }
  });
});

describe("the end of a session", () => {
  it("aborts running calls, refuses later ones before any request, and drops the ledger", async () => {
    const exchanges = fixtureOf("find-station").exchanges;
    const fetch = recorded(replayFetch(exchanges, 0));
    const { session: made, events } = session(fetch);
    expect((await made.call(tool("find"), { query: "Köln Hbf" }, request())).ok).toBe(true);
    made.close();
    expect(made.closed).toBe(true);
    const asked = fetch.urls.length;
    const after = errorOf(await made.call(tool("station"), { station: "S1" }, request()));
    expect(after.code).toBe("aborted");
    expect(fetch.urls).toHaveLength(asked);
    expect(events.map((event) => event.event)).toContain("session_closed");
  });

  it("keeps the ledgers of two sessions of one process apart", async () => {
    const exchanges = fixtureOf("find-station").exchanges;
    const fetch = replayFetch(exchanges, 0);
    const first = await memorySession({ baseUrl: BASE_URL, fetch });
    const second = await memorySession({ baseUrl: BASE_URL, fetch });
    try {
      await first.client.callTool({ name: "find", arguments: { query: "Köln Hbf" } });
      const foreign = await second.client.callTool({
        name: "station",
        arguments: { station: "S1" },
      });
      expect(foreign.isError).toBe(true);
      expect((foreign.content as { text: string }[])[0]?.text).toContain('"unknown_handle"');
      const own = await first.client.callTool({ name: "station", arguments: { station: "S1" } });
      expect(own.isError).toBeUndefined();
    } finally {
      await first.close();
      await second.close();
    }
  });
});

describe("the API's rate limit", () => {
  it("passes a 429 on with its wait and sends no call of that tool until the wait has passed", async () => {
    let now = 1_000_000;
    const gate = new RateGate(() => now);
    const fetch = answeringFetch((url) =>
      url.pathname === "/api/v1/search"
        ? Response.json({ error: "rate_limited" }, { status: 429, headers: { "retry-after": "7" } })
        : Response.json({ error: "not_found" }, { status: 404 }),
    );
    const { session: made } = session(fetch, { gate });
    const limited = errorOf(await made.call(tool("find"), { query: "Köln Hbf" }, request()));
    expect(limited).toMatchObject({
      code: "rate_limited",
      retryable: true,
      retryAfterSeconds: 7,
      httpStatus: 429,
    });
    expect(fetch.urls).toHaveLength(1);
    now += 2_000;
    const held = errorOf(await made.call(tool("find"), { query: "Köln Hbf" }, request()));
    expect(held).toMatchObject({ code: "rate_limited", retryable: true, retryAfterSeconds: 5 });
    expect(fetch.urls).toHaveLength(1);
    const { session: other } = session(fetch, { gate });
    expect(errorOf(await other.call(tool("find"), { query: "Berlin" }, request())).code).toBe(
      "rate_limited",
    );
    expect(fetch.urls).toHaveLength(1);
    await made.call(tool("stats"), { scope: "network" }, request());
    expect(fetch.urls).toHaveLength(2);
    now += 5_001;
    await made.call(tool("find"), { query: "Köln Hbf" }, request());
    expect(fetch.urls).toHaveLength(3);
  });

  it("waits a stated default when a 429 names no wait", () => {
    let now = 0;
    const gate = new RateGate(() => now);
    gate.observe("find", {
      ok: false,
      tool: "find",
      error: {
        code: "rate_limited",
        message: "x",
        retryable: true,
        retryAfterSeconds: null,
        issues: [],
        httpStatus: 429,
        apiCode: "rate_limited",
      },
      routes: [],
      fetchedAt: "2026-10-25T18:00:00+01:00",
    });
    expect(gate.waitSeconds("find")).toBe(DEFAULT_RATE_WAIT_SECONDS);
    now += DEFAULT_RATE_WAIT_SECONDS * 1000;
    expect(gate.waitSeconds("find")).toBeNull();
  });
});

describe("a full ledger", () => {
  it("answers ledger_full once, then goes on with a fresh ledger that never gives a number twice", async () => {
    const ledger = new IdLedger();
    for (let i = 0; i < LEDGER_MAX_ENTRIES; i += 1) {
      ledger.register({ kind: "station", id: randomUUID(), label: `Station ${i}` });
    }
    const fetch = recorded(replayFetch(fixtureOf("find-station").exchanges, 0));
    const { session: made, events } = session(fetch, { ledger });
    const full = errorOf(await made.call(tool("find"), { query: "Köln Hbf" }, request()));
    expect(full.code).toBe("ledger_full");
    expect(events.map((event) => event.event)).toContain("ledger_renewed");
    const found = await made.call(tool("find"), { query: "Köln Hbf" }, request());
    if (!found.ok) throw new Error(found.error.code);
    expect(JSON.stringify(found.data)).toContain(`"S${LEDGER_MAX_ENTRIES + 1}"`);
    const old = errorOf(await made.call(tool("station"), { station: "S1" }, request()));
    expect(old.code).toBe("unknown_handle");
    const fresh = await made.call(
      tool("station"),
      { station: `S${LEDGER_MAX_ENTRIES + 1}` },
      request(),
    );
    expect(fresh.ok).toBe(true);
  });
});

describe("the log", () => {
  it("writes one event per call with the session, the request id, the tool, the outcome and the time, and no argument", async () => {
    const fetch = answeringFetch(() => Response.json({ error: "not_found" }, { status: 404 }));
    const { session: made, events } = session(fetch);
    await made.call(tool("find"), { query: "Secret Street 5" }, request());
    const call = events.find((event) => event.event === "tool_call");
    expect(call).toMatchObject({
      event: "tool_call",
      session: made.id,
      request: requestId,
      tool: "find",
      ok: false,
      code: "not_found",
    });
    expect(call?.ms).toBeTypeOf("number");
    expect(JSON.stringify(events)).not.toContain("Secret Street");
  });
});
