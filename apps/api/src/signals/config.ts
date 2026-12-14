import { createDatabase, type DatabaseOptions } from "@gerlines/db";
import { ConfigurationError } from "../config.ts";
import { SignalsService } from "./service.ts";
import { DatabaseSignalStore } from "./store.ts";

type Environment = Readonly<Record<string, string | undefined>>;

export const SIGNALS_STATEMENT_TIMEOUT_MS = 5_000;
export const SIGNALS_CONNECTION_TIMEOUT_MS = 2_000;
/** Connections of the signal pool, and so the signal and weather reads that run at once in this process. */
export const SIGNALS_MAX_CONNECTIONS = 4;

const DATABASE_VARIABLES = [
  "SIGNALS_DATABASE_URL",
  "STATS_DATABASE_URL",
  "SEARCH_DATABASE_URL",
] as const;

/**
 * The pool of the signal and weather reads: `SIGNALS_DATABASE_URL` (a read-only role is enough), else the statistics
 * or search database; undefined when none is set and the routes answer 503 not_configured. Every transaction is read
 * only, since a fallback may be a role that owns its tables; a statement stops after 5 s and a request waits at most
 * 2 s for a connection.
 */
export function signalsDatabaseOptions(
  env: Environment,
  logger: { error(line: string): void },
): DatabaseOptions | undefined {
  const variable = DATABASE_VARIABLES.find((name) => env[name]?.trim());
  const databaseUrl = variable && env[variable]?.trim();
  if (!variable || !databaseUrl) return undefined;
  if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
    throw new ConfigurationError(`${variable} must be a postgres:// URL`);
  }
  return {
    databaseUrl,
    applicationName: "gerlines-api-signals",
    maxConnections: SIGNALS_MAX_CONNECTIONS,
    statementTimeoutMs: SIGNALS_STATEMENT_TIMEOUT_MS,
    queryTimeoutMs: SIGNALS_STATEMENT_TIMEOUT_MS + 2_000,
    connectionTimeoutMs: SIGNALS_CONNECTION_TIMEOUT_MS,
    readOnly: true,
    onPoolError: (error) => logger.error(`signals database connection failed: ${error.name}`),
  };
}

/** The signal service, or undefined when no database is set. */
export function signalsFromEnv(
  env: Environment,
  logger: { error(line: string): void },
): SignalsService | undefined {
  const options = signalsDatabaseOptions(env, logger);
  return options && new SignalsService(new DatabaseSignalStore(createDatabase(options)));
}
