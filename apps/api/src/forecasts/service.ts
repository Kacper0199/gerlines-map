import {
  type ForecastModels,
  type ForecastSource,
  type TrackRecord,
  type WeatherDelay,
  WeatherDelayFile,
  type WeatherDelayReason,
} from "@gerlines/schema/forecasts";
import {
  entriesOfKind,
  type ModelEntry,
  type ModelRegistry,
} from "@gerlines/schema/model-registry";
import { MODEL_REGISTRY } from "@gerlines/schema/model-registry-file";
import type { ArtefactFiles } from "./artefacts.ts";
import { OutlookService } from "./outlooks.ts";

export const WEATHER_DELAY_ID = "weather-delay";

export interface ForecastServiceOptions {
  readonly registry?: ModelRegistry;
  /** The served artefact folder; undefined when `FORECAST_ARTEFACTS_DIR` is not set. */
  readonly artefacts: Pick<ArtefactFiles, "read"> | undefined;
  readonly log?: (line: string) => void;
}

/** The sources block of an entry: the shape of the signal routes, from the registry's inputs only. */
export function sourcesOf(entries: readonly ModelEntry[]): ForecastSource[] {
  const seen = new Map<string, ForecastSource>();
  for (const entry of entries) {
    for (const input of entry.inputs) {
      if (!seen.has(input.id))
        seen.set(input.id, { ...input, display: "show", newestKnownAt: null });
    }
  }
  return [...seen.values()];
}

function unavailable(entry: ModelEntry, reason: WeatherDelayReason): WeatherDelay {
  return {
    available: false,
    reason,
    model: entry,
    method: null,
    window: null,
    rows: null,
    stations: null,
    statements: [],
    notShown: null,
    sources: sourcesOf([entry]),
    artefact: null,
  };
}

function parseJson(bytes: Buffer): unknown {
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    return undefined;
  }
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a);
  return left.size === a.length && a.length === b.length && b.every((item) => left.has(item));
}

/**
 * The weather statements and the track record as the model registry allows them. Whether anything may be shown
 * comes from the registry only; the artefact gives the numbers, unchanged, and must agree with the registry's entry
 * (its format, its evidence files by sha256, and, for an entry that may be shown, exactly the statements listed).
 */
export class ForecastService {
  readonly #registry: ModelRegistry;
  readonly #artefacts: Pick<ArtefactFiles, "read"> | undefined;
  readonly #log: (line: string) => void;
  /** The outlook answers (docs/forecasting.md section 15), from the same registry and artefact folder. */
  readonly outlooks: OutlookService;
  #answered: { readonly sha256: string; readonly answer: WeatherDelay } | null = null;

  constructor({
    registry = MODEL_REGISTRY,
    artefacts,
    log = () => undefined,
  }: ForecastServiceOptions) {
    this.#registry = registry;
    this.#artefacts = artefacts;
    this.#log = log;
    this.outlooks = new OutlookService({ registry, artefacts, log });
  }

  get configured(): boolean {
    return this.#artefacts !== undefined;
  }

  /** The newest registry entry of the weather statements. */
  weatherEntry(): ModelEntry {
    const entry = entriesOfKind("association", this.#registry).find(
      (item) => item.id === WEATHER_DELAY_ID,
    );
    if (!entry) throw new Error("the model registry has no weather-delay entry");
    return entry;
  }

  /** The answer of `GET /api/v1/weather-delay`; null when no artefact folder is configured. */
  async weatherDelay(): Promise<WeatherDelay | null> {
    if (!this.#artefacts) return null;
    const entry = this.weatherEntry();
    if (entry.artefact === null) return unavailable(entry, "artefact_missing");
    const read = await this.#artefacts.read(entry.artefact.path);
    if (read.kind === "missing") return unavailable(entry, "artefact_missing");
    if (read.kind === "invalid") {
      this.#log(`weather-delay artefact refused: ${read.why}`);
      return unavailable(entry, "artefact_invalid");
    }
    if (this.#answered?.sha256 === read.sha256) return this.#answered.answer;
    const answer = this.#answerOf(entry, entry.artefact, read.bytes, read.sha256);
    this.#answered = { sha256: read.sha256, answer };
    return answer;
  }

  /** The answer for one artefact's bytes, parsed and checked once per sha256. */
  #answerOf(
    entry: ModelEntry,
    artefact: NonNullable<ModelEntry["artefact"]>,
    bytes: Buffer,
    sha256: string,
  ): WeatherDelay {
    const parsed = WeatherDelayFile.safeParse(parseJson(bytes));
    if (
      !parsed.success ||
      parsed.data.format !== artefact.format ||
      parsed.data.formatVersion !== artefact.formatVersion
    ) {
      this.#log("weather-delay artefact refused: not the format the registry names");
      return unavailable(entry, "artefact_invalid");
    }
    const file = parsed.data;
    const evidenceHolds = artefact.evidence.every((needed) =>
      file.inputs.some((input) => input.file === needed.file && input.sha256 === needed.sha256),
    );
    const allowed = file.statements.map((statement) => statement.id);
    const showable = entry.state === "may_be_shown";
    if (
      sha256 !== artefact.sha256 ||
      file.model.id !== entry.id ||
      file.model.version !== entry.version ||
      !evidenceHolds ||
      (showable && !sameSet(allowed, entry.shows))
    ) {
      this.#log("weather-delay artefact refused: it differs from the model registry");
      return unavailable(entry, "registry_mismatch");
    }
    return {
      available: true,
      reason: null,
      model: entry,
      method: file.method,
      window: file.window,
      rows: file.rows,
      stations: file.stations,
      statements: showable ? file.statements : [],
      notShown: file.notShown,
      sources: sourcesOf([entry]),
      artefact: {
        format: file.format,
        formatVersion: file.formatVersion,
        sha256,
        inputs: file.inputs,
      },
    };
  }

  /** The answer of `GET /api/v1/forecasts/models`: the newest version of every producer, in the registry's order. */
  models(): ForecastModels {
    const newest = new Map<string, ModelEntry>();
    for (const entry of this.#registry.entries) {
      const held = newest.get(entry.id);
      if (held === undefined || held.version < entry.version) newest.set(entry.id, entry);
    }
    return {
      models: [...newest.values()].map((entry) => ({
        id: entry.id,
        version: entry.version,
        kind: entry.kind,
        title: entry.title,
        state: entry.state,
        sentence: entry.sentence,
        window: entry.window,
        gates: entry.gates,
        shown: entry.shows.length,
        sources: sourcesOf([entry]),
      })),
    };
  }

  /**
   * The answer of `GET /api/v1/forecasts/track-record`: collecting while no producer may be shown, each producer as
   * its id, version, state, gates, its one sentence and its sources, and nothing else of its entry. Null when the
   * registry would let a producer be shown, since no score table exists yet to show it with.
   */
  trackRecord(): TrackRecord | null {
    const entries = entriesOfKind("error_table", this.#registry);
    if (entries.some((entry) => entry.state === "may_be_shown")) return null;
    const producers = entries.map((entry) => ({
      id: entry.id,
      version: entry.version,
      state: entry.state,
      gates: entry.gates,
      sentence: entry.sentence,
      sources: sourcesOf([entry]),
    }));
    return { state: "collecting", producers };
  }
}
