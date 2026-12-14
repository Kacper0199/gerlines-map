import type { ForecastSource } from "@gerlines/schema/forecasts";
import type { ModelEntry, ModelRegistry } from "@gerlines/schema/model-registry";
import {
  DISRUPTION_DURATION_ID,
  type DisruptionDuration,
  DisruptionDurationFile,
  NETWORK_OUTLOOK_ID,
  type NetworkOutlook,
  NetworkOutlookFile,
  type OutlookGroup,
  type OutlookReason,
  PUNCTUALITY_OUTLOOK_ID,
  PunctualityIndexFile,
  type PunctualityLine,
  type PunctualityLines,
  type PunctualityOutlook,
  PunctualityShardFile,
  type PunctualityStation,
  type StationSize,
  shownStatements,
  TRANSFER_SUCCESS_ID,
  type TransferLookup,
  type TransferSuccess,
  TransferSuccessFile,
} from "@gerlines/schema/outlooks";
import type { ArtefactFiles } from "./artefacts.ts";

type OutlookFile =
  | NetworkOutlookFile
  | PunctualityIndexFile
  | TransferSuccessFile
  | DisruptionDurationFile;

interface Parser<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

type Loaded<T> =
  | { readonly ok: true; readonly entry: ModelEntry; readonly file: T; readonly sha256: string }
  | { readonly ok: false; readonly entry: ModelEntry; readonly reason: OutlookReason };

export interface OutlookServiceOptions {
  readonly registry: ModelRegistry;
  readonly artefacts: Pick<ArtefactFiles, "read"> | undefined;
  readonly log?: (line: string) => void;
}

export interface TransferQuestion {
  readonly planned: number;
  readonly from: OutlookGroup;
  readonly to: OutlookGroup;
  readonly size: StationSize | null;
  readonly station: number | null;
}

const BERLIN_DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Berlin",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const DAY_MS = 86_400_000;

function sourcesOf(entry: ModelEntry): ForecastSource[] {
  return entry.inputs.map((input) => ({ ...input, display: "show", newestKnownAt: null }));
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

/** The Berlin calendar day of `at`. */
export function berlinDay(at: Date): string {
  return BERLIN_DAY.format(at);
}

/** The calendar day after the Berlin day of `at`. */
export function berlinTomorrow(at: Date): string {
  const [year, month, day] = BERLIN_DAY.format(at).split("-").map(Number);
  return new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, (day ?? 1) + 1)).toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/**
 * The outlook answers as the model registry allows them (docs/forecasting.md section 15). The registry alone decides
 * whether a producer may be shown; a served file gives numbers only when its own sha256 is the registry's pin, its
 * evidence is the registry's and the display cells it shows are exactly the registry's `shows`.
 */
export class OutlookService {
  readonly #registry: ModelRegistry;
  readonly #artefacts: Pick<ArtefactFiles, "read"> | undefined;
  readonly #log: (line: string) => void;
  readonly #parsed = new Map<string, { sha256: string; loaded: Loaded<unknown> }>();

  constructor({ registry, artefacts, log = () => undefined }: OutlookServiceOptions) {
    this.#registry = registry;
    this.#artefacts = artefacts;
    this.#log = log;
  }

  get configured(): boolean {
    return this.#artefacts !== undefined;
  }

  /** The newest registry entry of a producer. */
  entry(id: string): ModelEntry {
    const found = this.#registry.entries
      .filter((item) => item.id === id)
      .sort((a, b) => b.version - a.version)[0];
    if (!found) throw new Error(`the model registry has no ${id} entry`);
    return found;
  }

  async #load<T extends OutlookFile>(id: string, parser: Parser<T>): Promise<Loaded<T>> {
    const entry = this.entry(id);
    const refuse = (reason: OutlookReason): Loaded<T> => ({ ok: false, entry, reason });
    if (entry.state !== "may_be_shown") return refuse("not_shown");
    if (!this.#artefacts || entry.artefact === null) return refuse("artefact_missing");
    const read = await this.#artefacts.read(entry.artefact.path);
    if (read.kind === "missing") return refuse("artefact_missing");
    if (read.kind === "invalid") {
      this.#log(`${id} artefact refused: ${read.why}`);
      return refuse("artefact_invalid");
    }
    const cached = this.#parsed.get(id);
    if (cached?.sha256 === read.sha256) return cached.loaded as Loaded<T>;
    const parsed = parser.safeParse(parseJson(read.bytes));
    let loaded: Loaded<T>;
    if (!parsed.success || parsed.data.format !== entry.artefact.format) {
      this.#log(`${id} artefact refused: not the format the registry names`);
      loaded = refuse("artefact_invalid");
    } else {
      const file = parsed.data;
      const evidence = entry.artefact.evidence.every((needed) =>
        file.inputs.some((input) => input.file === needed.file && input.sha256 === needed.sha256),
      );
      const agrees =
        read.sha256 === entry.artefact.sha256 &&
        file.formatVersion === entry.artefact.formatVersion &&
        file.model.id === entry.id &&
        file.model.version === entry.version &&
        evidence &&
        sameSet(shownStatements(file), entry.shows);
      if (!agrees) this.#log(`${id} artefact refused: it differs from the model registry`);
      loaded = agrees
        ? { ok: true, entry, file, sha256: read.sha256 }
        : refuse("registry_mismatch");
    }
    this.#parsed.set(id, { sha256: read.sha256, loaded });
    return loaded;
  }

  #envelope<T extends OutlookFile>(loaded: Loaded<T>) {
    return {
      available: loaded.ok,
      reason: loaded.ok ? null : loaded.reason,
      model: loaded.entry,
      sources: sourcesOf(loaded.entry),
      artefact: loaded.ok
        ? {
            format: loaded.file.format,
            formatVersion: loaded.file.formatVersion,
            sha256: loaded.sha256,
            inputs: loaded.file.inputs,
          }
        : null,
    };
  }

  /**
   * `GET /api/v1/forecasts/outlook`: the answer as it stood for the instant shown (`at`, else `clock`). The origin
   * is the newest observed day that was complete before that instant, the fan is the one made from it, and the
   * history ends with it: nothing known only afterwards is served. The day of the instant lies one day after a
   * fresh origin (`today`), the day after it two (`tomorrow`).
   */
  async network(at: Date | null, clock: Date): Promise<NetworkOutlook> {
    const loaded = await this.#load(NETWORK_OUTLOOK_ID, NetworkOutlookFile);
    const asked = at === null ? null : at.toISOString();
    if (!loaded.ok) {
      return {
        ...this.#envelope(loaded),
        at: asked,
        tomorrow: null,
        quantiles: null,
        series: null,
        worseThanUsualPoints: null,
        entities: [],
      };
    }
    const { file } = loaded;
    const instant = at ?? clock;
    const today = berlinDay(instant);
    const day = berlinTomorrow(instant);
    const entities = file.entities.map((entity) => {
      const origin = entity.origins.findLast((made) => made.day < today) ?? null;
      const cells = new Map(entity.cells.map((cell) => [cell.horizon, cell]));
      const horizons = (origin?.forecasts ?? []).flatMap((made) => {
        const cell = cells.get(made.horizon);
        return cell?.shown
          ? [{ ...made, shown: true, gates: cell.gates, scores: cell.scores }]
          : [];
      });
      return {
        id: entity.id,
        lastObserved:
          origin === null
            ? null
            : { day: origin.day, share: origin.share, arrivals: origin.arrivals },
        today: horizons.find((cell) => cell.targetDay === today) ?? null,
        tomorrow: horizons.find((cell) => cell.targetDay === day) ?? null,
        horizons,
        notShown: entity.cells
          .filter((cell) => !cell.shown)
          .map((cell) => ({ horizon: cell.horizon, gates: cell.gates })),
        history: entity.history.filter((past) => past.day < today),
      };
    });
    const originDay = entities[0]?.lastObserved?.day ?? null;
    const horizon = originDay === null ? null : daysBetween(originDay, day);
    const inRange = horizon !== null && horizon <= 14;
    let reason: "beyond_series" | "before_series" | "not_shown" | null = null;
    if (horizon === null) reason = "before_series";
    else if (!inRange) reason = "beyond_series";
    else if (entities.every((entity) => entity.tomorrow === null)) reason = "not_shown";
    return {
      ...this.#envelope(loaded),
      at: asked,
      tomorrow: { day, horizon: inRange ? horizon : null, reason },
      quantiles: file.quantiles,
      series: file.series,
      worseThanUsualPoints: file.worseThanUsualPoints,
      entities,
    };
  }

  /** `GET /api/v1/forecasts/punctuality/lines`: the lines that have a grid. */
  async punctualityLines(): Promise<PunctualityLines> {
    const loaded = await this.#load(PUNCTUALITY_OUTLOOK_ID, PunctualityIndexFile);
    if (!loaded.ok) return { ...this.#envelope(loaded), window: null, lines: [] };
    const { line } = loaded.file.kinds;
    return {
      ...this.#envelope(loaded),
      window: line.window,
      lines: line.index.map(({ shard: _shard, ...row }) => row),
    };
  }

  /** The entity of one shard file, checked against the index's sha256 of that file. */
  async #entityOf(
    named: { path: string; sha256: string } | undefined,
    kind: "station" | "line",
    id: string,
  ): Promise<
    { station: PunctualityStation | null; line: PunctualityLine | null } | OutlookReason | "unknown"
  > {
    if (!named || !this.#artefacts) return "artefact_missing";
    const read = await this.#artefacts.read(named.path);
    if (read.kind === "missing") return "artefact_missing";
    if (read.kind === "invalid") return "artefact_invalid";
    if (read.sha256 !== named.sha256) return "registry_mismatch";
    const parsed = PunctualityShardFile.safeParse(parseJson(read.bytes));
    if (!parsed.success || parsed.data.kind !== kind) return "artefact_invalid";
    const shard = parsed.data;
    if (!(id in shard.entities)) return "unknown";
    return shard.kind === "station"
      ? { station: shard.entities[id] ?? null, line: null }
      : { station: null, line: shard.entities[id] ?? null };
  }

  /**
   * `GET /api/v1/forecasts/punctuality`: the grid of one station (by EVA) or one line (by key); `unknown` when the
   * served file holds no such entity.
   */
  async punctuality(kind: "station" | "line", id: string): Promise<PunctualityOutlook | "unknown"> {
    const loaded = await this.#load(PUNCTUALITY_OUTLOOK_ID, PunctualityIndexFile);
    const empty = {
      kind,
      station: null,
      line: null,
      cellColumns: null,
      minimum: null,
      window: null,
    };
    if (!loaded.ok) return { ...this.#envelope(loaded), ...empty };
    const { file } = loaded;
    const index = file.kinds[kind];
    const shard = shardOf(file, kind, id);
    if (shard === null) return "unknown";
    const entity = await this.#entityOf(index.files[shard], kind, id);
    if (entity === "unknown") return "unknown";
    if (typeof entity === "string") {
      return { ...this.#envelope({ ok: false, entry: loaded.entry, reason: entity }), ...empty };
    }
    return {
      ...this.#envelope(loaded),
      kind,
      ...entity,
      cellColumns: file.cellColumns,
      minimum: file.minimum,
      window: index.window,
    };
  }

  /** `GET /api/v1/forecasts/transfer`: the table, and the answer to one question when one is asked. */
  async transfer(question: TransferQuestion | null): Promise<TransferSuccess> {
    const loaded = await this.#load(TRANSFER_SUCCESS_ID, TransferSuccessFile);
    if (!loaded.ok) return { ...this.#envelope(loaded), table: null, lookup: null };
    const {
      format: _f,
      formatVersion: _v,
      model: _m,
      gates: _g,
      inputs: _i,
      ...table
    } = loaded.file;
    return {
      ...this.#envelope(loaded),
      table,
      lookup: question === null ? null : transferLookup(loaded.file, question),
    };
  }

  /**
   * `GET /api/v1/forecasts/disruption-durations`: the classes that may be shown, each with its curve. The reading at the
   * third train leaves only for the stations it was judged at: asked for as a group, or by naming one of them.
   */
  async durations(asked: ThirdTrainScope): Promise<DisruptionDuration> {
    const loaded = await this.#load(DISRUPTION_DURATION_ID, DisruptionDurationFile);
    if (!loaded.ok) {
      return {
        ...this.#envelope(loaded),
        episode: null,
        window: null,
        pooled: null,
        classes: [],
        notShown: [],
        notShownByRule: [],
        thirdTrain: null,
      };
    }
    const { file } = loaded;
    const station = typeof asked === "number" ? asked : null;
    const applies =
      file.thirdTrain !== null &&
      (asked === "other_stations" ||
        (station !== null && file.thirdTrain.stations.includes(station)));
    return {
      ...this.#envelope(loaded),
      episode: file.episode,
      window: file.window,
      pooled: file.pooled,
      classes: file.classes
        .filter((entry) => entry.shown)
        .map((entry) => (applies ? entry : { ...entry, afterThirdTrain: null })),
      notShown: file.classes
        .filter((entry) => !entry.shown)
        .map(({ id, level, gates }) => ({ id, level, gates })),
      notShownByRule: file.notShownByRule,
      thirdTrain: file.thirdTrain && {
        evas: file.thirdTrain.evas,
        minArrivalsPerDay: file.thirdTrain.minArrivalsPerDay,
        station,
        applies,
      },
    };
  }
}

/** Whose reading at the third train a request asks for: none, the group of other stations, or one station by EVA. */
export type ThirdTrainScope = null | "other_stations" | number;

/** The shard that holds an entity, from the index; null when the index does not list it. */
function shardOf(file: PunctualityIndexFile, kind: "station" | "line", id: string): number | null {
  if (kind === "line") return file.kinds.line.index.find((row) => row.key === id)?.shard ?? null;
  const eva = Number(id);
  return file.kinds.station.index.includes(eva) ? eva % file.kinds.station.shards : null;
}

/** The size class of a station in the table: its listed class, else small. */
export function stationSize(file: TransferSuccessFile, eva: number): StationSize {
  for (const size of ["hub", "large", "medium"] as const) {
    if (file.stations[size].includes(eva)) return size;
  }
  return "small";
}

/** One question against the table: the chance for the planned minutes, or why there is none. */
export function transferLookup(
  file: TransferSuccessFile,
  question: TransferQuestion,
): TransferLookup {
  const size =
    question.size ?? (question.station === null ? "small" : stationSize(file, question.station));
  const head = {
    planned: question.planned,
    from: question.from,
    to: question.to,
    size,
    station: question.station,
  };
  const [first, last] = file.slack;
  if (question.planned < first || question.planned > last) {
    return { ...head, chance: null, pairs: null, reason: "outside_slack" };
  }
  const cell = file.cells.find(
    (item) => item.from === question.from && item.to === question.to && item.size === size,
  );
  const chance = cell?.chance[question.planned - first] ?? null;
  const pairs = cell?.pairs[question.planned - first] ?? null;
  return chance === null
    ? { ...head, chance: null, pairs: null, reason: "not_shown" }
    : { ...head, chance, pairs, reason: null };
}
