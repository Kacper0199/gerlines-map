import committed from "./model-registry.json" with { type: "json" };
import {
  entryOf,
  type ModelEntry,
  type ModelRegistry,
  readModelRegistry,
} from "./model-registry.ts";

/**
 * The committed model registry, `model-registry.json`, parsed when this module loads. Only the API and the tests
 * import it; the contracts in `forecasts.ts` and `model-registry.ts` never do, so a client that imports a contract does
 * not carry or parse the registry.
 */
export const MODEL_REGISTRY: ModelRegistry = readModelRegistry(committed);

/** The committed entry of one producer version, or null. */
export function registryEntry(id: string, version: number): ModelEntry | null {
  return entryOf(MODEL_REGISTRY, id, version);
}
