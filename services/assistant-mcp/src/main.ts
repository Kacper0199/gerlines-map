import { ConfigError, readConfig, type ServerConfig } from "./config.ts";
import { errorSummary, type LogEvent, silentLogger, stderrLogger } from "./log.ts";
import { serveOverStdio } from "./stdio.ts";

/** Exits once stdout and stderr have taken what was written, so no answer or log line is cut. */
function exitAfterFlush(code: number): void {
  process.stdout.write("", () => process.stderr.write("", () => process.exit(code)));
}

function fail(event: string, error: unknown, code: number): void {
  const line: LogEvent = { event, ...errorSummary(error) };
  stderrLogger((text) => void process.stderr.write(text, () => process.exit(code)))(line);
}

process.on("uncaughtException", (error) => fail("fatal", error, 1));
process.on("unhandledRejection", (error) => fail("fatal", error, 1));

function configured(): ServerConfig | null {
  try {
    return readConfig(process.env);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    fail("config_error", error, 2);
    return null;
  }
}

const config = configured();
if (config) {
  const log = config.log ? stderrLogger() : silentLogger;
  const handle = serveOverStdio(config, log, () => exitAfterFlush(0));
  const stop = () => void handle.close().finally(() => exitAfterFlush(0));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
