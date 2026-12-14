import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const USAGE = `Usage: node scripts/transcript.ts <calls.json>
Starts the server on stdio as a desktop client would, lists its tools, makes the calls in
<calls.json> ([{ "tool": "find", "arguments": { "query": "Köln Hbf" } }, ...]) in order, and prints
the JSON-RPC transcript as JSON on stdout, with every call the client itself refused (a result that
failed its check against the listed output schema). The server gets GERLINES_API_URL,
GERLINES_MCP_*, APP_NAME and APP_CONTACT from this environment.`;

interface Call {
  readonly tool: string;
  readonly arguments: Record<string, unknown>;
}

type Message = Parameters<NonNullable<StdioClientTransport["onmessage"]>>[0];

interface Entry {
  readonly at: string;
  readonly from: "client" | "server";
  readonly message: Message;
}

/** The SDK's stdio transport with every message in both directions written down. */
class RecordingTransport {
  readonly entries: Entry[] = [];
  private readonly inner: StdioClientTransport;
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: Message) => void;

  constructor(inner: StdioClientTransport) {
    this.inner = inner;
    inner.onmessage = (message) => {
      this.entries.push({ at: new Date().toISOString(), from: "server", message });
      this.onmessage?.(message);
    };
    inner.onclose = () => this.onclose?.();
    inner.onerror = (error) => this.onerror?.(error);
  }

  start(): Promise<void> {
    return this.inner.start();
  }

  send(message: Message): Promise<void> {
    this.entries.push({ at: new Date().toISOString(), from: "client", message });
    return this.inner.send(message);
  }

  close(): Promise<void> {
    return this.inner.close();
  }
}

const PASSED = /^(GERLINES_API_URL|GERLINES_MCP_[A-Z_]+|APP_NAME|APP_CONTACT)$/;

async function main(): Promise<void> {
  const file = process.argv[2];
  if (!file) {
    process.stderr.write(`${USAGE}\n`);
    process.exit(2);
  }
  const calls = JSON.parse(readFileSync(file, "utf8")) as Call[];
  const env: Record<string, string> = { ...getDefaultEnvironment() };
  for (const [name, value] of Object.entries(process.env)) {
    if (PASSED.test(name) && value !== undefined) env[name] = value;
  }
  const transport = new RecordingTransport(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("../src/main.ts", import.meta.url))],
      env,
      stderr: "inherit",
    }),
  );
  const client = new Client({ name: "gerlines-transcript", version: "0.1.0" });
  await client.connect(transport);
  await client.listTools();
  const refusals: { call: number; tool: string; message: string }[] = [];
  for (const [index, call] of calls.entries()) {
    try {
      await client.callTool({ name: call.tool, arguments: call.arguments });
    } catch (error) {
      refusals.push({ call: index, tool: call.tool, message: (error as Error).message });
    }
  }
  const protocolEra = client.getProtocolEra();
  await client.close();
  const transcript = { protocolEra, refusals, entries: transport.entries };
  process.stdout.write(`${JSON.stringify(transcript, null, 2)}\n`);
}

await main();
