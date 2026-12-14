import { createDatabase, type DatabaseOptions } from "@gerlines/db";
import { ConfigurationError } from "../config.ts";
import { missingStatsGrants, reportStatsGrants } from "./grants.ts";
import { DatabaseStatsReader, StatsService } from "./service.ts";

type Environment = Readonly<Record<string, string | undefined>>;

export const STATS_STATEMENT_TIMEOUT_MS = 10_000;

export const STATS_CONNECTION_TIMEOUT_MS = 2_000;

/** The six reads of the statistics gate, and one for the lane every sources read goes through (`ReadLane`). */
export const STATS_POOL_SIZE = 7;

/**
 * The pool options of the statistics database: `STATS_DATABASE_URL` (a read-only role is enough),
 * else `SEARCH_DATABASE_URL`; undefined when neither is set. A request waits at most 2 s for a
 * connection, so a full pool answers 503 instead of queueing.
 */
export function statsDatabaseOptions(
  env: Environment,
  logger: { error(line: string): void },
): DatabaseOptions | undefined {
  const databaseUrl = env.STATS_DATABASE_URL?.trim() || env.SEARCH_DATABASE_URL?.trim();
  if (!databaseUrl) return undefined;
  if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
    throw new ConfigurationError("STATS_DATABASE_URL must be a postgres:// URL");
  }
  return {
    databaseUrl,
    applicationName: "gerlines-api-stats",
    maxConnections: STATS_POOL_SIZE,
    statementTimeoutMs: STATS_STATEMENT_TIMEOUT_MS,
    queryTimeoutMs: STATS_STATEMENT_TIMEOUT_MS + 5_000,
    connectionTimeoutMs: STATS_CONNECTION_TIMEOUT_MS,
    onPoolError: (error) => logger.error(`stats database connection failed: ${error.message}`),
  };
}

/**
 * The statistics service, or undefined when no database is set and the routes answer 503 not_configured. It checks
 * once that its role may read `STATS_READ_GRANTS` and says in the log which it may not.
 */
export function statsFromEnv(
  env: Environment,
  logger: { error(line: string): void },
): StatsService | undefined {
  const options = statsDatabaseOptions(env, logger);
  if (!options) return undefined;
  const db = createDatabase(options);
  void reportStatsGrants(() => missingStatsGrants(db), logger);
  return new StatsService(new DatabaseStatsReader(db), Date.now, {
    logger,
    ...sourcesWaitOf(env),
  });
}

const WAIT_MAX_MS = 60_000;

function waitOf(env: Environment, name: string): number | undefined {
  const text = env[name]?.trim();
  if (!text) return undefined;
  const ms = /^\d{1,5}$/.test(text) ? Number(text) : Number.NaN;
  if (!Number.isInteger(ms) || ms > WAIT_MAX_MS) {
    throw new ConfigurationError(
      `${name} must be a whole number of milliseconds from 0 to ${WAIT_MAX_MS}`,
    );
  }
  return ms;
}

/**
 * How long a sources block may follow the figures (`STATS_SOURCES_GRACE_MS`, 250 ms) and take in all
 * (`STATS_SOURCES_DEADLINE_MS`, 2,000 ms) before an answer goes without it; a recording of answers waits longer.
 */
export function sourcesWaitOf(env: Environment): {
  sourcesGraceMs?: number;
  sourcesDeadlineMs?: number;
} {
  const grace = waitOf(env, "STATS_SOURCES_GRACE_MS");
  const deadline = waitOf(env, "STATS_SOURCES_DEADLINE_MS");
  return {
    ...(grace === undefined ? {} : { sourcesGraceMs: grace }),
    ...(deadline === undefined ? {} : { sourcesDeadlineMs: deadline }),
  };
}
