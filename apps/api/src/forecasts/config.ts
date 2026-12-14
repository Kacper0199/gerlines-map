import { isAbsolute } from "node:path";
import { ConfigurationError } from "../config.ts";
import { monotonicNow } from "../monotonic.ts";
import { throttledLog } from "../throttled-log.ts";
import { ArtefactFiles } from "./artefacts.ts";
import { ForecastService } from "./service.ts";

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * `FORECAST_ARTEFACTS_DIR`: the absolute folder of the served forecast artefacts, each at the path its model registry
 * entry names (`weather-delay/v1/weather-delay.json`). Unset or empty: undefined, and the weather route answers 503
 * not_configured. The folder need not exist at start: while a file is absent its route says not available.
 */
export function forecastArtefactsDir(env: Environment): string | undefined {
  const value = env.FORECAST_ARTEFACTS_DIR?.trim();
  if (!value) return undefined;
  if (!isAbsolute(value)) {
    throw new ConfigurationError("FORECAST_ARTEFACTS_DIR must be an absolute path");
  }
  return value;
}

/** The forecast service of the process: the committed model registry and the artefact folder, if one is set. */
export function forecastsFromEnv(
  env: Environment,
  logger: { error(line: string): void },
  now: () => number = monotonicNow,
): ForecastService {
  const folder = forecastArtefactsDir(env);
  return new ForecastService({
    artefacts: folder === undefined ? undefined : new ArtefactFiles(folder),
    log: throttledLog((line) => logger.error(line), now),
  });
}
