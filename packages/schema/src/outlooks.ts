import { z } from "zod";
import { ForecastSource } from "./forecasts.ts";
import { ModelEntry } from "./model-registry.ts";

/**
 * The outlook routes (docs/forecasting.md section 15): the network's day ahead, the punctuality of a station or a
 * line by weekday and hour, transfer success and disruption durations. Each is served from a file written by
 * `gerlines-predict outlook`, pinned by the model registry; a number leaves only for a display cell whose gates
 * passed, and an answer that may not be shown holds the registry's entry and nothing else.
 */

export const NETWORK_OUTLOOK_PATH = "/api/v1/forecasts/outlook";
export const PUNCTUALITY_OUTLOOK_PATH = "/api/v1/forecasts/punctuality";
export const PUNCTUALITY_LINES_PATH = "/api/v1/forecasts/punctuality/lines";
export const TRANSFER_SUCCESS_PATH = "/api/v1/forecasts/transfer";
export const DISRUPTION_DURATION_PATH = "/api/v1/forecasts/disruption-durations";

export const NETWORK_OUTLOOK_ID = "network-outlook";
export const PUNCTUALITY_OUTLOOK_ID = "punctuality-outlook";
export const TRANSFER_SUCCESS_ID = "transfer-success";
export const DISRUPTION_DURATION_ID = "disruption-duration";

export const OUTLOOK_REASONS = [
  "artefact_missing",
  "artefact_invalid",
  "registry_mismatch",
  "not_shown",
] as const;
export const OUTLOOK_GROUPS = ["long_distance", "regional", "sbahn"] as const;
export const OUTLOOK_ENTITIES = ["germany", ...OUTLOOK_GROUPS] as const;
export const OUTLOOK_DAY_TYPES = ["workday", "saturday", "sunday"] as const;
export const STATION_SIZES = ["small", "medium", "large", "hub"] as const;
export const OUTLOOK_GATE_RESULTS = ["passed", "failed", "not_enough_data"] as const;
export const TOMORROW_REASONS = ["beyond_series", "before_series", "not_shown"] as const;
export const TRANSFER_LOOKUP_REASONS = ["outside_slack", "not_shown"] as const;

const Day = z.iso.date();
const Share = z.number().min(0).max(1);
const Count = z.int().min(0);
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const Path = z.string().regex(/^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/);
const Group = z.enum(OUTLOOK_GROUPS);
const Gates = z.record(z.string().regex(/^[a-z0-9_]{1,64}$/), z.enum(OUTLOOK_GATE_RESULTS));
const Window = z.strictObject({ firstDay: Day, lastDay: Day });
const ModelRef = z.strictObject({ id: z.string(), version: z.int().min(1) });
export const OutlookInput = z.strictObject({ file: Path, sha256: Sha256 });
const Reason = z.enum(OUTLOOK_REASONS);

export const OutlookArtefact = z.strictObject({
  format: z.string(),
  formatVersion: z.int().min(1),
  sha256: Sha256,
  inputs: z.array(OutlookInput).min(1),
});

const Envelope = {
  available: z.boolean(),
  reason: Reason.nullable(),
  model: ModelEntry,
  sources: z.array(ForecastSource),
  artefact: OutlookArtefact.nullable(),
};

/* The network's day ahead. */

export const NetworkHorizon = z.strictObject({
  horizon: z.int().min(1).max(14),
  targetDay: Day,
  dayType: z.enum(OUTLOOK_DAY_TYPES),
  shown: z.boolean(),
  gates: Gates,
  /** The median of the 8 previous days of the target's weekday type, as known on the last observed day. */
  usual: Share.nullable(),
  /** The share on time at the file's quantiles (5, 10, 25, 50, 75, 90, 95 %). */
  quantiles: z.array(Share).length(7).nullable(),
  worseThanUsual: z.strictObject({ chance: Share, threshold: Share }).nullable(),
  scores: z
    .strictObject({
      days: Count,
      window: z.tuple([Day, Day]),
      maeModel: z.number().min(0),
      maeNaive: z.number().min(0),
      skill: z.number(),
      coverage80: Share,
    })
    .nullable(),
});

export const NetworkDay = z.strictObject({
  day: Day,
  share: Share,
  arrivals: Count,
  /** The forecast made the day before: the 80 % range and the median; null where none was made or may be shown. */
  dayAhead: z.strictObject({ low: Share, median: Share, high: Share }).nullable(),
});

/** A forecast as the file holds it: made from one origin day for one horizon that may be shown. */
export const NetworkForecast = NetworkHorizon.pick({
  horizon: true,
  targetDay: true,
  dayType: true,
  worseThanUsual: true,
}).extend({ usual: Share, quantiles: z.array(Share).length(7) });

export const NetworkCell = NetworkHorizon.pick({
  horizon: true,
  shown: true,
  gates: true,
  scores: true,
});

const NetworkObserved = z.strictObject({ day: Day, share: Share, arrivals: Count });

export const NetworkEntityFile = z.strictObject({
  id: z.enum(OUTLOOK_ENTITIES),
  /** The gate state of each horizon; a number is held only for a horizon that may be shown. */
  cells: z.array(NetworkCell).length(14),
  /** Per origin day, oldest first, the forecasts made from it for the horizons that may be shown. */
  origins: z.array(NetworkObserved.extend({ forecasts: z.array(NetworkForecast).min(1) })),
  /** Every observed day of the series, oldest first. */
  history: z.array(NetworkDay),
});

const NetworkSeries = z.strictObject({
  source: z.string(),
  firstDay: Day,
  lastDay: Day,
  share: z.string(),
});

export const NetworkOutlookFile = z.strictObject({
  format: z.literal("gerlines-network-outlook"),
  formatVersion: z.literal(1),
  model: ModelRef,
  quantiles: z.array(Share).length(7),
  series: NetworkSeries,
  worseThanUsualPoints: Share,
  entities: z.array(NetworkEntityFile).min(1),
  inputs: z.array(OutlookInput).min(1),
});

export const NetworkEntity = z.strictObject({
  id: z.enum(OUTLOOK_ENTITIES),
  /** The origin: the newest observed day that was complete before the instant shown; null when there is none. */
  lastObserved: NetworkObserved.nullable(),
  /** The forecast for the day of the instant shown (one day after a fresh origin), when it may be shown. */
  today: NetworkHorizon.nullable(),
  /** The forecast for the day after the instant shown (two days after a fresh origin), when it may be shown. */
  tomorrow: NetworkHorizon.nullable(),
  /** Every horizon that may be shown, nearest first: the fan from the origin. */
  horizons: z.array(NetworkHorizon),
  /** The horizons judged and not shown, with their gates and no number. */
  notShown: z.array(z.strictObject({ horizon: z.int().min(1).max(14), gates: Gates })),
  history: z.array(NetworkDay),
});

export const NetworkOutlook = z.strictObject({
  ...Envelope,
  /** The instant the answer was asked for; null when the request named none. */
  at: z.iso.datetime({ offset: true }).nullable(),
  /** The day after `at` in Europe/Berlin and how many days it lies after the last observed day. */
  tomorrow: z
    .strictObject({
      day: Day,
      horizon: z.int().nullable(),
      reason: z.enum(TOMORROW_REASONS).nullable(),
    })
    .nullable(),
  quantiles: z.array(Share).length(7).nullable(),
  series: NetworkSeries.nullable(),
  worseThanUsualPoints: Share.nullable(),
  entities: z.array(NetworkEntity),
});

/* The punctuality of a station or a line by weekday and hour. */

/** `[weekday (0 Monday to 6 Sunday or holiday), hour, chance, arrivals, days, range low, range high]`. */
export const PunctualityCell = z.tuple([
  z.int().min(0).max(6),
  z.int().min(0).max(23),
  Share,
  Count,
  Count,
  Share.nullable(),
  Share.nullable(),
]);

export const PunctualityGroup = z.strictObject({
  group: Group,
  arrivals: Count,
  share: Share,
  bands: z
    .strictObject({
      under3: Share,
      under6: Share,
      under16: Share,
      under60: Share,
      cancelled: Share,
    })
    .nullable(),
  cells: z.array(PunctualityCell),
});

export const PunctualityStation = z.strictObject({
  eva: z.int().min(1),
  name: z.string().nullable(),
  groups: z.array(PunctualityGroup).min(1),
});

export const PunctualityLine = z.strictObject({
  key: z.string().min(1),
  name: z.string().min(1),
  ends: z.array(z.string()),
  groups: z.array(PunctualityGroup).min(1),
});

export const PunctualityLineRow = z.strictObject({
  key: z.string().min(1),
  name: z.string().min(1),
  group: Group,
  ends: z.array(z.string()),
  busiestEva: z.int().min(1),
  stations: Count,
  shard: Count,
});

const ShardFile = z.strictObject({ path: Path, sha256: Sha256, bytes: Count });
const kindIndex = <T extends z.ZodType>(row: T) =>
  z.strictObject({
    shards: z.int().min(1),
    files: z.array(ShardFile).min(1),
    entities: Count,
    window: Window,
    pseudoCount: z.int().min(1),
    shownGroups: z.array(Group),
    index: z.array(row),
  });

const PunctualityMinimum = z.strictObject({
  arrivals: Count,
  days: Count,
  rangeDays: Count,
  rangeMedianArrivals: Count,
});

export const PunctualityIndexFile = z.strictObject({
  format: z.literal("gerlines-punctuality-outlook"),
  formatVersion: z.literal(1),
  model: ModelRef,
  cellColumns: z.array(z.string()).length(7),
  minimum: PunctualityMinimum,
  kinds: z.strictObject({
    station: kindIndex(z.int().min(1)),
    line: kindIndex(PunctualityLineRow),
  }),
  inputs: z.array(OutlookInput).min(1),
});

export const PunctualityShardFile = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("station"),
    shard: Count,
    entities: z.record(z.string(), PunctualityStation),
  }),
  z.strictObject({
    kind: z.literal("line"),
    shard: Count,
    entities: z.record(z.string(), PunctualityLine),
  }),
]);

export const PunctualityOutlook = z.strictObject({
  ...Envelope,
  kind: z.enum(["station", "line"]),
  station: PunctualityStation.nullable(),
  line: PunctualityLine.nullable(),
  cellColumns: z.array(z.string()).length(7).nullable(),
  minimum: PunctualityMinimum.nullable(),
  window: Window.nullable(),
});

export const PunctualityLines = z.strictObject({
  ...Envelope,
  window: Window.nullable(),
  lines: z.array(PunctualityLineRow.omit({ shard: true })),
});

/* Transfer success. */

export const TransferBand = z.strictObject({
  slack: z.tuple([z.int().min(1), z.int().min(1)]),
  shown: z.boolean(),
  pairs: Count.nullable(),
  cancelled: Count.nullable(),
  /** Pairs per realised gap in whole minutes over `gapGrid`, both ends clipped. */
  gap: z.array(Count).nullable(),
});

export const TransferCell = z.strictObject({
  from: Group,
  to: Group,
  size: z.enum(STATION_SIZES),
  /** The chance per planned minute of slack, from the first to the last of `slack`; null where not shown. */
  chance: z.array(Share.nullable()),
  pairs: z.array(Count),
  bands: z.array(TransferBand),
});

/**
 * What stands beside the cells: the recipe was judged on the archive's 2025 and again on a later summer. `shown` cells
 * lay within 5 points on both, `failedLater` of those that passed on the archive did not pass later, and the mean gaps
 * are the mean distance between chance and observed share over the cells shown. `archiveWithoutSize` is the share of the
 * archive's pairs at stations without a size class, which no test read.
 */
export const TransferTests = z.strictObject({
  cells: Count,
  shown: Count,
  passedOnArchive: Count,
  failedLater: Count,
  archiveMeanGap: Share,
  laterMeanGap: Share,
  archiveWithoutSize: Share,
});

const TransferTable = {
  tests: TransferTests.nullable(),
  needsMinutes: z.int().min(0),
  slack: z.tuple([z.int().min(1), z.int().min(1)]),
  gapGrid: z.tuple([z.int(), z.int()]),
  window: Window,
  groups: z.array(Group),
  sizes: z.array(
    z.strictObject({
      id: z.enum(STATION_SIZES),
      arrivalsPerDay: z.tuple([Count, Count.nullable()]),
    }),
  ),
  /** The stations of each class above small, by EVA; every other station is small. */
  stations: z.strictObject({
    medium: z.array(z.int()),
    large: z.array(z.int()),
    hub: z.array(z.int()),
  }),
  cells: z.array(TransferCell),
};

export const TransferSuccessFile = z.strictObject({
  format: z.literal("gerlines-transfer-success"),
  formatVersion: z.literal(1),
  model: ModelRef,
  ...TransferTable,
  gates: Gates,
  inputs: z.array(OutlookInput).min(1),
});

export const TransferLookup = z.strictObject({
  planned: z.int(),
  from: Group,
  to: Group,
  size: z.enum(STATION_SIZES),
  station: z.int().nullable(),
  chance: Share.nullable(),
  pairs: Count.nullable(),
  reason: z.enum(TRANSFER_LOOKUP_REASONS).nullable(),
});

export const TransferSuccess = z.strictObject({
  ...Envelope,
  table: z.strictObject(TransferTable).nullable(),
  /** The answer to one question, when the request asked one (`planned`, `from`, `to` and `size` or `station`). */
  lookup: TransferLookup.nullable(),
});

/* Disruption durations. */

const DurationCurve = {
  episodes: Count,
  quantiles: z.strictObject({ p25: Count, p50: Count, p75: Count, p90: Count }),
  survival: z.array(z.strictObject({ minutes: Count, share: Share })),
};

/**
 * The chance, read when the third train of a run has passed, that the run is over within 60 more minutes, with the
 * quantiles of the minutes that remained; null until that reading has passed its own gate.
 */
export const DurationAfterThirdTrain = z.strictObject({
  runs: Count,
  within60: Share,
  remaining: z.strictObject({ p50: Count, p75: Count, p90: Count }),
});

export const DurationDecayPoint = z.strictObject({
  fromMinute: z.int(),
  lateExcess: z.number().min(-1).max(1),
  low: z.number().min(-1).max(1).nullable(),
  high: z.number().min(-1).max(1).nullable(),
  arrivals: Count,
  days: Count,
});

const DurationClassHead = {
  id: z.string().regex(/^[a-z_]+(\.[a-z_]+)?$/),
  level: z.enum(["cause", "family"]),
  gates: Gates,
};

export const DurationClass = z.strictObject({
  ...DurationClassHead,
  shown: z.literal(true),
  ...DurationCurve,
  afterThirdTrain: DurationAfterThirdTrain.nullable(),
  /** Null while the decay is withdrawn. */
  decay: z.array(DurationDecayPoint).nullable(),
});

export const DurationClassNotShown = z.strictObject({
  ...DurationClassHead,
  shown: z.literal(false),
});

const DurationEpisode = z.strictObject({
  gapMinutes: Count,
  minTrains: Count,
  /** The EVA numbers of the stations the runs were counted at. */
  evas: Count,
});
const DurationRule = z.strictObject({ id: z.string(), reason: z.literal("persons_rule") });
/**
 * Where `afterThirdTrain` was fitted and judged: stations outside those of `episode`, with at least so many observed
 * rail arrivals a day; null while no class carries that reading.
 */
const DurationThirdTrain = z.strictObject({ evas: Count, minArrivalsPerDay: Count });

/**
 * The reading does not carry over to the busiest stations, so an answer holds it only when the request asked for the
 * other stations as a group or named one of them. `applies` says whether it did.
 */
const DurationThirdTrainAnswer = DurationThirdTrain.extend({
  station: z.int().nullable(),
  applies: z.boolean(),
});

export const DisruptionDurationFile = z.strictObject({
  format: z.literal("gerlines-disruption-duration"),
  formatVersion: z.literal(1),
  model: ModelRef,
  episode: DurationEpisode,
  window: Window,
  pooled: z.strictObject(DurationCurve).nullable(),
  classes: z.array(z.discriminatedUnion("shown", [DurationClass, DurationClassNotShown])),
  notShownByRule: z.array(DurationRule),
  thirdTrain: DurationThirdTrain.extend({ stations: z.array(z.int().min(1)).min(1) }).nullable(),
  gates: Gates,
  inputs: z.array(OutlookInput).min(1),
});

export const DisruptionDuration = z
  .strictObject({
    ...Envelope,
    episode: DurationEpisode.nullable(),
    window: Window.nullable(),
    pooled: z.strictObject(DurationCurve).nullable(),
    classes: z.array(DurationClass),
    notShown: z.array(DurationClassNotShown.omit({ shown: true })),
    notShownByRule: z.array(DurationRule),
    thirdTrain: DurationThirdTrainAnswer.nullable(),
  })
  .refine(
    (answer) =>
      answer.thirdTrain?.applies === true ||
      answer.classes.every((entry) => entry.afterThirdTrain === null),
    {
      path: ["classes"],
      message: "the third train reading of other stations where it does not apply",
    },
  );

export type OutlookReason = (typeof OUTLOOK_REASONS)[number];
export type OutlookGroup = (typeof OUTLOOK_GROUPS)[number];
export type StationSize = (typeof STATION_SIZES)[number];
export type NetworkHorizon = z.infer<typeof NetworkHorizon>;
export type NetworkOutlookFile = z.infer<typeof NetworkOutlookFile>;
export type NetworkOutlook = z.infer<typeof NetworkOutlook>;
export type PunctualityIndexFile = z.infer<typeof PunctualityIndexFile>;
export type PunctualityShardFile = z.infer<typeof PunctualityShardFile>;
export type PunctualityOutlook = z.infer<typeof PunctualityOutlook>;
export type PunctualityStation = z.infer<typeof PunctualityStation>;
export type PunctualityLine = z.infer<typeof PunctualityLine>;
export type PunctualityLines = z.infer<typeof PunctualityLines>;
export type TransferSuccessFile = z.infer<typeof TransferSuccessFile>;
export type TransferSuccess = z.infer<typeof TransferSuccess>;
export type TransferLookup = z.infer<typeof TransferLookup>;
export type DisruptionDurationFile = z.infer<typeof DisruptionDurationFile>;
export type DisruptionDuration = z.infer<typeof DisruptionDuration>;

/** The registry's statement ids of the display cells an outlook file shows (model-registry `shows`). */
export function shownStatements(
  file: NetworkOutlookFile | PunctualityIndexFile | TransferSuccessFile | DisruptionDurationFile,
): string[] {
  switch (file.format) {
    case "gerlines-network-outlook":
      return file.entities.flatMap((entity) =>
        entity.cells
          .filter((cell) => cell.shown)
          .map((cell) => `DE.outlook.${entity.id}.${cell.horizon}`),
      );
    case "gerlines-punctuality-outlook":
      return (["station", "line"] as const).flatMap((kind) =>
        file.kinds[kind].shownGroups.map((group) => `DE.punctuality.${kind}_${group}.1`),
      );
    case "gerlines-transfer-success":
      return file.cells.flatMap((cell) =>
        cell.bands.flatMap((band, index) =>
          band.shown ? [`DE.transfer.${cell.from}_to_${cell.to}_at_${cell.size}.${index + 1}`] : [],
        ),
      );
    case "gerlines-disruption-duration":
      return file.classes
        .filter((entry) => entry.shown)
        .map((entry) => `DE.duration.${entry.id.replace(".", "_")}.1`);
  }
}
