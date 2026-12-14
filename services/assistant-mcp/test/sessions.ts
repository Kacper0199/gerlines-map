import { fileURLToPath } from "node:url";
import { ApiClient, type IdLedger, type ToolResult } from "@gerlines/assistant-tools";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Logger } from "../src/log.ts";
import { RateGate } from "../src/rate-gate.ts";
import { createServer } from "../src/server.ts";

export const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));

export const BERLIN_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+0[12]:00$/;

/** Anything that looks like a JavaScript stack frame or a file path of this machine. */
export const STACK_TRACE = /\n\s+at\s|\bat .+\.(ts|js|mjs):\d+|\/Users\/|node:internal/;

type CallToolOutput = Awaited<ReturnType<Client["callTool"]>>;

/** A local API URL carrying a user name and this password, built at run time. */
export function withPassword(password: string): string {
  const url = new URL("http://127.0.0.1:8787/");
  url.username = "user";
  url.password = password;
  return url.href;
}

export interface Opened {
  readonly client: Client;
  close(): Promise<void>;
}

export interface OpenedStdio extends Opened {
  /** Lines the server wrote on stderr. */
  readonly stderr: string[];
  readonly transport: StdioClientTransport;
}

export async function stdioSession(
  env: Record<string, string>,
  negotiation: "legacy" | "auto" = "legacy",
): Promise<OpenedStdio> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [MAIN],
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env },
    stderr: "pipe",
  });
  const stderr: string[] = [];
  let partial = "";
  transport.stderr?.on("data", (chunk: Buffer) => {
    const lines = (partial + chunk.toString("utf8")).split("\n");
    partial = lines.pop() ?? "";
    stderr.push(...lines);
  });
  const client = new Client(
    { name: "gerlines-mcp-test", version: "0.0.0" },
    { versionNegotiation: { mode: negotiation } },
  );
  await client.connect(transport);
  return { client, stderr, transport, close: () => client.close() };
}

export interface MemoryOptions {
  readonly baseUrl: string;
  readonly fetch?: (input: URL, init: RequestInit) => Promise<Response>;
  readonly ledger?: IdLedger;
  readonly gate?: RateGate;
  readonly callTimeoutMs?: number;
  readonly maxCallsInFlight?: number;
  readonly log?: Logger;
  readonly now?: () => number;
}

/** A session of the server in this process, over the SDK's linked in-memory transports. */
export async function memorySession(options: MemoryOptions): Promise<Opened> {
  const api = new ApiClient({
    baseUrl: options.baseUrl,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.now ? { now: options.now } : {}),
  });
  const server = createServer({
    api,
    gate: options.gate ?? new RateGate(),
    callTimeoutMs: options.callTimeoutMs ?? 30_000,
    maxCallsInFlight: options.maxCallsInFlight ?? 4,
    ...(options.ledger ? { ledger: options.ledger } : {}),
    ...(options.log ? { log: options.log } : {}),
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "gerlines-mcp-test", version: "0.0.0" });
  await client.connect(clientTransport);
  return {
    client,
    async close() {
      await client.close();
      await server.close();
    },
  };
}

/**
 * The tool result a call carried: the structured content of a success, which its text block
 * repeats, or the error result in the text block of an `isError` answer.
 */
export function resultOf(output: CallToolOutput): ToolResult<unknown> {
  const content = output.content as { type: string; text?: string }[];
  const first = content[0];
  if (content.length !== 1 || first?.type !== "text" || typeof first.text !== "string") {
    throw new Error("expected exactly one text block");
  }
  const parsed = JSON.parse(first.text) as ToolResult<unknown>;
  if (output.isError === true) {
    if (output.structuredContent !== undefined) throw new Error("an error carries no structure");
    if (parsed.ok !== false) throw new Error("an isError answer must hold an error result");
    return parsed;
  }
  if (JSON.stringify(output.structuredContent) !== first.text) {
    throw new Error("the text block must be the structured content as JSON");
  }
  return parsed;
}

export async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult<unknown>> {
  return resultOf(await client.callTool({ name, arguments: args }));
}

/** The result with its fetch times taken out, which differ between a replay and a live server. */
export function withoutFetchTimes(result: ToolResult<unknown>): unknown {
  if (result.ok) {
    return { ...result, provenance: { ...result.provenance, fetchedAt: "<fetchedAt>" } };
  }
  return { ...result, fetchedAt: "<fetchedAt>" };
}

export function fetchTimeOf(result: ToolResult<unknown>): string {
  return result.ok ? result.provenance.fetchedAt : result.fetchedAt;
}
