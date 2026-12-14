import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  type Exchange,
  pathBeforeTrainKinds,
} from "../../../packages/assistant-tools/test/conversation.ts";

export interface StubApi {
  /** Origin to pass as `GERLINES_API_URL`. */
  readonly url: string;
  /** Paths with query, in the order asked. */
  readonly asked: string[];
  /** Paths asked that no loaded exchange answers. */
  readonly misses: string[];
  /** User-Agent headers sent. */
  readonly agents: (string | undefined)[];
  /** Answers these recorded exchanges from now on, each by its path and query. */
  load(exchanges: readonly Exchange[]): void;
  /** Replaces the answer to every request (for limits and failures); null goes back to the recordings. */
  override(handler: ((request: IncomingMessage, response: ServerResponse) => void) | null): void;
  close(): Promise<void>;
}

/** The GerLines API as recorded: an HTTP server on 127.0.0.1 that replays the tool package's fixtures. */
export async function startStubApi(): Promise<StubApi> {
  let byPath = new Map<string, Exchange>();
  let custom: ((request: IncomingMessage, response: ServerResponse) => void) | null = null;
  const asked: string[] = [];
  const misses: string[] = [];
  const agents: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    asked.push(path);
    agents.push(request.headers["user-agent"]);
    if (custom) {
      custom(request, response);
      return;
    }
    const older = pathBeforeTrainKinds(new URL(path, "http://api.test"));
    const exchange = byPath.get(path) ?? byPath.get(older ?? path);
    if (!exchange) {
      misses.push(path);
      response.writeHead(599).end();
      return;
    }
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (exchange.retryAfter !== null) headers["retry-after"] = exchange.retryAfter;
    response.writeHead(exchange.status, headers);
    response.end(exchange.body === null ? undefined : JSON.stringify(exchange.body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    asked,
    misses,
    agents,
    load(exchanges) {
      byPath = new Map(exchanges.map((exchange) => [exchange.path, exchange]));
      asked.length = 0;
      misses.length = 0;
      agents.length = 0;
    },
    override(handler) {
      custom = handler;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
