import { ApiClient } from "@gerlines/assistant-tools";
import {
  type StdioServerHandle,
  StdioServerTransport,
  serveStdio,
} from "@modelcontextprotocol/server/stdio";
import type { ServerConfig } from "./config.ts";
import { type Logger, transportErrorSummary } from "./log.ts";
import { RateGate } from "./rate-gate.ts";
import { createServer } from "./server.ts";

/** Largest JSON-RPC message read from stdin; a tool call's arguments take a few kilobytes. */
export const MAX_MESSAGE_BYTES = 1024 * 1024;

/**
 * Serves one session over this process's stdin and stdout. The connection ends when the client
 * closes stdin, or when a message is larger than `MAX_MESSAGE_BYTES`; the session and its ledger
 * end with it and `onEnd` is told.
 */
export function serveOverStdio(
  config: ServerConfig,
  log: Logger,
  onEnd: () => void,
): StdioServerHandle {
  const api = new ApiClient({
    baseUrl: config.apiUrl,
    ...(config.userAgent ? { userAgent: config.userAgent } : {}),
  });
  const gate = new RateGate();
  const transport = new StdioServerTransport(process.stdin, process.stdout, {
    maxBufferSize: MAX_MESSAGE_BYTES,
  });
  const handle = serveStdio(
    () => {
      const server = createServer({
        api,
        gate,
        log,
        callTimeoutMs: config.callTimeoutMs,
        maxCallsInFlight: config.maxCallsInFlight,
      });
      const ended = server.server.onclose;
      server.server.onclose = () => {
        ended?.();
        onEnd();
      };
      return server;
    },
    {
      transport,
      onerror: (error) => log({ event: "transport_error", ...transportErrorSummary(error) }),
    },
  );
  log({ event: "listening", transport: config.transport, api: config.apiUrl });
  return handle;
}
