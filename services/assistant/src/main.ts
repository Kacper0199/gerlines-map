import { fileURLToPath } from "node:url";
import { ApiClient, type FetchLike } from "@gerlines/assistant-tools";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { clientResolver } from "./client.ts";
import { ConfigError, configOf } from "./config.ts";
import { Gate, recordedClientsWarning } from "./gate.ts";
import { modelsOf } from "./providers.ts";
import { RecordedStore } from "./recorded.ts";
import { SpendLedger } from "./usage.ts";

function log(event: Record<string, unknown>): void {
  process.stderr.write(`${JSON.stringify({ time: new Date().toISOString(), ...event })}\n`);
}

/** A fetch that names the assistant's client class to the API, which then counts its own budgets. */
function withClientClass(key: string): FetchLike {
  return (input, init) =>
    fetch(input, {
      ...init,
      headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${key}` },
    });
}

interface NodeEnv {
  readonly incoming?: { readonly socket?: { readonly remoteAddress?: string | undefined } };
}

function main(): void {
  let config: ReturnType<typeof configOf>;
  try {
    config = configOf(process.env, fileURLToPath(new URL("../recorded/", import.meta.url)));
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    log({ event: "config_error", message: error.message });
    process.exitCode = 2;
    return;
  }
  const clientsWarning = recordedClientsWarning(config.mode, process.env);
  if (clientsWarning !== null) log({ event: "warning", message: clientsWarning });
  const spend = new SpendLedger(config.usageFile);
  const recorded = new RecordedStore(config.recordedDir);
  const clientOf = clientResolver(process.env);
  const peers = new WeakMap<Request, string | undefined>();
  const app = createApp({
    config,
    models: modelsOf(config),
    api: new ApiClient({
      baseUrl: config.apiUrl,
      ...(config.userAgent === undefined ? {} : { userAgent: config.userAgent }),
      ...(config.apiKey === undefined ? {} : { fetch: withClientClass(config.apiKey) }),
    }),
    gate: new Gate(config, spend),
    spend,
    recorded,
    log,
    debug: process.env.ASSISTANT_DEBUG === "on" ? log : undefined,
    clientOf: (request) => clientOf(peers.get(request), request.headers),
  });
  const server = serve(
    {
      fetch: (request, env) => {
        peers.set(request, (env as NodeEnv).incoming?.socket?.remoteAddress);
        return app.fetch(request, env);
      },
      hostname: config.host,
      port: config.port,
    },
    (info) => {
      log({
        event: "listening",
        host: config.host,
        port: info.port,
        mode: config.mode,
        enabled: config.enabled,
        recorded: recorded.size,
        spentUsd: Number(spend.totalUsd().toFixed(4)),
      });
    },
  );
  for (const name of ["SIGINT", "SIGTERM"] as const) {
    process.on(name, () => server.close(() => process.exit(0)));
  }
}

main();
