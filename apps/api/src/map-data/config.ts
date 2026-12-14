import { createDatabase } from "@gerlines/db";
import { signalsDatabaseOptions } from "../signals/config.ts";
import { DatabaseSignalStore } from "../signals/store.ts";
import { MapDataService } from "./service.ts";
import { MapDataStore } from "./store.ts";
import { WorksService, WorksStore } from "./works.ts";

const MAP_DATA_MAX_CONNECTIONS = 4;
const WORKS_MAX_CONNECTIONS = 3;

/** The map layers' reads over a read-only pool of their own on the signal database; undefined when none is set. */
export function mapDataFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  logger: { error(line: string): void },
): MapDataService | undefined {
  const options = signalsDatabaseOptions(env, logger);
  if (!options) return undefined;
  const db = createDatabase({
    ...options,
    applicationName: "gerlines-api-map-data",
    maxConnections: MAP_DATA_MAX_CONNECTIONS,
  });
  return new MapDataService(new MapDataStore(db), new DatabaseSignalStore(db));
}

/** The works layer's read over its own small read-only pool on the signal database; undefined when none is set. */
export function mapWorksFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  logger: { error(line: string): void },
): WorksService | undefined {
  const options = signalsDatabaseOptions(env, logger);
  if (!options) return undefined;
  const db = createDatabase({
    ...options,
    applicationName: "gerlines-api-map-works",
    maxConnections: WORKS_MAX_CONNECTIONS,
  });
  return new WorksService(new WorksStore(db));
}
