import type { DatabaseOptions } from "@gerlines/db";
import type { Logger } from "../log.ts";

/** A connect that takes longer fails, so a hung database never stalls the fetches that await index writes. */
export const RECORDER_CONNECT_TIMEOUT_MS = 5_000;
/** An index statement that runs longer is cancelled; the reconcile writes its rows again from the files. */
export const RECORDER_STATEMENT_TIMEOUT_MS = 10_000;
/** An index statement that waits longer for a lock (a migration holding a recorder table) is cancelled. */
export const RECORDER_LOCK_TIMEOUT_MS = 5_000;
/** The client stops waiting for an answer after this long, even when the server never cancels. */
export const RECORDER_QUERY_TIMEOUT_MS = 15_000;

/**
 * Pool options of the recorder's index database. An error of an idle pooled connection (a database
 * restart) is logged and never ends the process: the files are the truth and the index reconciles later.
 * Every statement is bounded, so a write the database holds back fails and is repaired by the reconcile.
 */
export function recorderDatabaseOptions(
  databaseUrl: string,
  logger: Logger,
  connectTimeoutMs: number = RECORDER_CONNECT_TIMEOUT_MS,
  maxConnections = 4,
): DatabaseOptions {
  return {
    databaseUrl,
    applicationName: "gerlines-recorder",
    maxConnections,
    connectionTimeoutMs: connectTimeoutMs,
    statementTimeoutMs: RECORDER_STATEMENT_TIMEOUT_MS,
    lockTimeoutMs: RECORDER_LOCK_TIMEOUT_MS,
    queryTimeoutMs: RECORDER_QUERY_TIMEOUT_MS,
    onPoolError: (error) =>
      logger.log("warn", "database connection failed, the index reconciles from files later", {
        error: error.message,
      }),
  };
}
