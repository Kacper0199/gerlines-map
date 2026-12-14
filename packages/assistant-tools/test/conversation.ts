import { readFileSync } from "node:fs";
import { ApiClient, type FetchLike } from "../src/api-client.ts";
import { IdLedger } from "../src/ledger.ts";
import type { ToolResult } from "../src/result.ts";
import type { ToolDefinition } from "../src/tool.ts";
import { TOOLS } from "../src/tools/index.ts";
import type { Conversation, SeedEntry } from "./cases.ts";

export const BASE_URL = "http://api.test";

/** One recorded request of the API and its answer, as the tools made it. */
export interface Exchange {
  /** When the answer arrived, on the API's clock. */
  readonly at: string;
  readonly path: string;
  readonly status: number;
  readonly retryAfter: string | null;
  readonly body: unknown;
}

export interface Fixture {
  readonly conversation: string;
  readonly note: string;
  readonly recorded: {
    readonly at: string;
    readonly apiClock: string;
    readonly database: string;
    readonly serviceDate: string;
    readonly answeredBy: string;
  };
  readonly seed: readonly SeedEntry[];
  readonly exchanges: readonly Exchange[];
}

export const FIXTURE_DIRECTORY = new URL("./fixtures/", import.meta.url);

export function fixtureOf(id: string): Fixture {
  return JSON.parse(readFileSync(new URL(`${id}.json`, FIXTURE_DIRECTORY), "utf8")) as Fixture;
}

export function toolNamed(name: string): ToolDefinition {
  const tool = TOOLS.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  return tool;
}

export interface ReplayFetch extends FetchLike {
  readonly asked: string[];
  /** The API clock of the answer given last, so a replayed result keeps its recorded fetch time. */
  readonly clock: () => number;
}

/**
 * The journeys path of the recordings of 2026-11, made before the tool named its train kinds. Their bodies are that older
 * query's answers; what the tool asks now is checked in journeys-query.test.ts, until `pnpm record` runs again.
 */
export function pathBeforeTrainKinds(input: URL): string | null {
  if (input.searchParams.get("replacementBuses") !== "true") return null;
  const older = new URL(input);
  older.searchParams.delete("categories");
  older.searchParams.delete("replacementBuses");
  return `${older.pathname}${older.search}`;
}

/** Answers each recorded path with its recorded answer; any other request fails the test. */
export function replayFetch(exchanges: readonly Exchange[], start: number): ReplayFetch {
  const byPath = new Map(exchanges.map((exchange) => [exchange.path, exchange]));
  const asked: string[] = [];
  let current = start;
  const replay = async (input: URL) => {
    const path = `${input.pathname}${input.search}`;
    asked.push(path);
    const exchange = byPath.get(path) ?? byPath.get(pathBeforeTrainKinds(input) ?? path);
    if (!exchange) throw new Error(`no recorded answer for ${path}`);
    current = Date.parse(exchange.at);
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (exchange.retryAfter !== null) headers["retry-after"] = exchange.retryAfter;
    return new Response(exchange.body === null ? null : JSON.stringify(exchange.body), {
      status: exchange.status,
      headers,
    });
  };
  return Object.assign(replay, { asked, clock: () => current });
}

export interface ConversationRun {
  readonly ledger: IdLedger;
  /** The results as the model gets them, tables in column form. */
  readonly results: ToolResult<unknown>[];
  /** The same results with every table expanded to row objects. */
  readonly rows: ToolResult<unknown>[];
}

/** Runs the steps of a conversation in order on one ledger, seeded with what the viewer has open. */
export async function runConversation(
  conversation: Conversation,
  fetch: FetchLike,
  seed: readonly SeedEntry[],
  now: () => number,
  onInternalError?: (tool: string, error: unknown) => void,
  form: "columns" | "rows" = "columns",
): Promise<ConversationRun> {
  const ledger = new IdLedger();
  for (const entry of seed)
    ledger.register({ kind: entry.kind, id: entry.id, label: entry.label } as never);
  const api = new ApiClient({ baseUrl: BASE_URL, fetch, now });
  const results: ToolResult<unknown>[] = [];
  const rows: ToolResult<unknown>[] = [];
  for (const step of conversation.steps) {
    const tool = toolNamed(step.tool);
    const result = await tool.execute(step.input, {
      api,
      ledger,
      form,
      ...(onInternalError ? { onInternalError } : {}),
    });
    results.push(result);
    rows.push(form === "rows" ? result : tool.rows(result));
  }
  return { ledger, results, rows };
}

export async function replay(
  conversation: Conversation,
  form: "columns" | "rows" = "columns",
): Promise<ConversationRun & { fixture: Fixture; asked: string[] }> {
  const fixture = fixtureOf(conversation.id);
  const fetch = replayFetch(fixture.exchanges, Date.parse(fixture.recorded.apiClock));
  const run = await runConversation(
    conversation,
    fetch,
    fixture.seed,
    fetch.clock,
    (tool, error) => {
      throw new Error(
        `${tool} failed inside: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
    form,
  );
  return { ...run, fixture, asked: fetch.asked };
}
