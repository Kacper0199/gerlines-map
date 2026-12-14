import { z } from "zod";
import { ModelEntry, ModelGate, StatementId } from "./model-registry.ts";
import { SignalSource } from "./signals.ts";

/**
 * Forecast programme answers (docs/forecasting.md sections 11 and 12, docs/weather-delay.md).
 *
 * `GET /api/v1/weather-delay`: the statements about weather and delay that the method allows, read from the served
 * artefact `gerlines-weather-delay` version 1 and shown only as far as the model registry's entry says. Each is an
 * association measured in one year of past data at the busiest DB stations, not a forecast and not a cause.
 * Differences are more late arrivals per 100 arrivals (percentage points) at the precision of the method note, one
 * decimal; the Holm p-value has two significant digits.
 *
 * `GET /api/v1/forecasts/track-record`: the state of the public track record and the registry entries of the
 * producers it scores. While nothing has passed a shadow it is collecting and carries no score.
 *
 * Every number in an answer is the artefact's or the registry's, unchanged; a missing artefact gives no number.
 */

export const WEATHER_DELAY_PATH = "/api/v1/weather-delay";
export const TRACK_RECORD_PATH = "/api/v1/forecasts/track-record";
export const FORECAST_MODELS_PATH = "/api/v1/forecasts/models";

/** The gates of docs/weather-delay.md, as the curve table names them (`minimum_sample` is its `shown`). */
export const WEATHER_DELAY_GATES = [
  "minimum_sample",
  "effective_days",
  "effective_episodes",
  "newey_west",
  "blocks",
  "holm",
  "placebo_newey_west",
  "placebo_blocks",
  "robustness",
] as const;

/** What the method labels exploratory and never shows as a finding. */
export const WEATHER_DELAY_EXPLORATORY = [
  "laender",
  "late16",
  "late6_or_cancelled",
  "cancelled",
  "median",
  "bins_outside_the_primary_set",
  "gust_24h",
  "snow_next",
] as const;

/**
 * Why no statement is served: `artefact_missing`, no file at the registry's path under the artefact folder;
 * `artefact_invalid`, a file that is not the format the registry names; `registry_mismatch`, a file whose
 * statements or evidence differ from the registry's entry.
 */
export const WEATHER_DELAY_REASONS = [
  "artefact_missing",
  "artefact_invalid",
  "registry_mismatch",
] as const;

export const WEATHER_DELAY_LABEL = "An association in past data, not a forecast and not a cause.";

const Points = z.number().min(-100).max(100);
const Count = z.int().min(0);
const Day = z.iso.date();
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const Group = z.enum(["long_distance", "regional", "sbahn"]);
const Variable = z.enum(["temperature", "gust", "precipitation", "snow", "gust_24h", "snow_next"]);
const Unit = z.enum(["°C", "m/s", "mm", "cm"]);
const INPUT_FILES = [
  "curves/curves.csv",
  "curves/run.json",
  "curves-second-year/curves.csv",
  "curves-second-year/run.json",
  "plan/plan.json",
] as const;

/**
 * The sources block of a forecast answer: the shape of the signal routes' block, built from the model registry's
 * inputs. `attribution` is the line docs/data-sources.md gives for this use, null while it gives none;
 * `newestKnownAt` is null, since the inputs are files read once and not rows known at an instant.
 */
export const ForecastSource = z.strictObject({
  ...SignalSource.shape,
  attribution: z.string().trim().min(1).max(500).nullable(),
});

export const WeatherDelayBin = z.strictObject({
  index: z.int().min(0).max(9),
  label: z.string().min(1).max(40),
});

const BinOf = {
  id: StatementId,
  scope: z.literal("DE"),
  group: Group,
  variable: Variable,
  unit: Unit,
  bin: WeatherDelayBin,
  /** The comparison bin: the difference is this bin against it, within the same calendar strata. */
  reference: WeatherDelayBin,
};

export const WeatherDelayStatement = z.strictObject({
  ...BinOf,
  /** Late by 6 minutes: an observed arrival 360 seconds or more after plan. */
  outcome: z.literal("late6"),
  /** The difference to the reference bin with its Newey-West 95 % interval across days, in points. */
  difference: z.strictObject({ estimate: Points, low: Points, high: Points }),
  /** The 7-day block bootstrap interval, the second view. */
  blocks: z.strictObject({ low: Points, high: Points }),
  /** Real minus placebo (the weather of 28 days earlier), Newey-West and 7-day block intervals. */
  paired: z.strictObject({
    estimate: Points,
    low: Points,
    high: Points,
    blockLow: Points,
    blockHigh: Points,
  }),
  /** Holm-adjusted over the 33 bins of the primary set. */
  holmP: z.number().min(0).max(1),
  counts: z.strictObject({
    planned: Count,
    observed: Count,
    days: Count,
    /** Kish's effective number of days. */
    effectiveDays: z.number().min(0),
    spells: Count,
    episodes: Count,
    effectiveEpisodes: z.number().min(0),
  }),
  referenceCounts: z.strictObject({ observed: Count, days: Count }),
  /** The fixed sentence of the method note with this statement's words and number. */
  sentence: z.string().min(1).max(500),
  /** The service days this statement rests on (model version 2 on; version 1 had one window). */
  window: z.strictObject({ firstDay: Day, lastDay: Day, days: z.int().min(1) }).optional(),
  /** How many seasons it rests on, shown beside it, such as "three winters, most of it January to February 2026". */
  mark: z.string().min(1).max(120).optional(),
});

export const WeatherDelayNotShownBin = z.strictObject({
  ...BinOf,
  gatesFailed: z.array(z.enum(WEATHER_DELAY_GATES)).min(1),
});

export const WeatherDelayNotShown = z.strictObject({
  /** The bins of the primary set that are not shown, with the gates each fails; no number. */
  primary: z.array(WeatherDelayNotShownBin).max(33),
  exploratory: z.array(z.enum(WEATHER_DELAY_EXPLORATORY)),
});

export const WeatherDelayMethod = z.strictObject({
  outcome: z.literal("late6"),
  outcomeSeconds: z.literal(360),
  unit: z.literal("more late arrivals per 100 arrivals"),
  /** Calendar strata: local hour, weekday type and half month (or month), and the Land for Germany. */
  strata: z.enum(["half-month", "month"]),
  replicates: z.int().min(1),
  seed: z.int().min(0),
  blockDays: z.int().min(1),
  placeboShiftDays: z.literal(28),
  withoutTimetableChange: z.boolean(),
  germanyOnly: z.boolean(),
});

export const WeatherDelayWindow = z.strictObject({
  firstDay: Day,
  lastDay: Day,
  days: z.int().min(1),
  daysLeftOut: z.array(Day),
});

export const WeatherDelayRows = z.strictObject({
  planned: Count,
  observed: Count,
  cancelled: Count,
});

export const WeatherDelayStations = z.strictObject({
  stations: z.int().min(1),
  evaNumbers: z.int().min(1),
  perLand: z.int().min(1),
});

export const WeatherDelayInput = z.strictObject({
  file: z.enum(INPUT_FILES),
  bytes: Count,
  sha256: Sha256,
});

/** The served artefact as `gerlines-weather statements` writes it (pipelines/weather). */
export const WeatherDelayFile = z.strictObject({
  format: z.literal("gerlines-weather-delay"),
  formatVersion: z.literal(1),
  model: z.strictObject({ id: z.literal("weather-delay"), version: z.int().min(1) }),
  label: z.literal(WEATHER_DELAY_LABEL),
  method: WeatherDelayMethod,
  window: WeatherDelayWindow,
  rows: WeatherDelayRows,
  stations: WeatherDelayStations,
  statements: z.array(WeatherDelayStatement).max(33),
  notShown: WeatherDelayNotShown,
  inputs: z.array(WeatherDelayInput).length(3),
});

export const WeatherDelay = z
  .strictObject({
    /** False when the artefact is missing, invalid or differs from the registry: then nothing below is a number. */
    available: z.boolean(),
    reason: z.enum(WEATHER_DELAY_REASONS).nullable(),
    /** The registry's entry: state, gates, the fixed sentence, labels in three languages, window, inputs. */
    model: ModelEntry,
    method: WeatherDelayMethod.nullable(),
    window: WeatherDelayWindow.nullable(),
    rows: WeatherDelayRows.nullable(),
    stations: WeatherDelayStations.nullable(),
    /** Only the statements the registry's entry lists, and only while its state is may_be_shown. */
    statements: z.array(WeatherDelayStatement),
    notShown: WeatherDelayNotShown.nullable(),
    sources: z.array(ForecastSource).min(1),
    artefact: z
      .strictObject({
        format: z.literal("gerlines-weather-delay"),
        formatVersion: z.literal(1),
        /** The sha256 of the file the answer was read from. */
        sha256: Sha256,
        inputs: z.array(WeatherDelayInput).length(3),
      })
      .nullable(),
  })
  .superRefine((answer, context) => {
    const parts = [
      answer.method,
      answer.window,
      answer.rows,
      answer.stations,
      answer.notShown,
      answer.artefact,
    ];
    const complete = answer.available
      ? answer.reason === null && parts.every((part) => part !== null)
      : answer.reason !== null &&
        answer.statements.length === 0 &&
        parts.every((part) => part === null);
    if (!complete) {
      context.addIssue({
        code: "custom",
        path: ["available"],
        message:
          "an available answer has every part and no reason; an unavailable one has a reason and no part",
      });
    }
    if (answer.model.state !== "may_be_shown" && answer.statements.length > 0) {
      context.addIssue({
        code: "custom",
        path: ["statements"],
        message: "statements of an entry that may not be shown",
      });
    }
    const listed = new Set(answer.model.shows);
    if (answer.statements.some((statement) => !listed.has(statement.id))) {
      context.addIssue({
        code: "custom",
        path: ["statements"],
        message: "a statement the registry does not list",
      });
    }
  });

/**
 * A producer on the track record: what its registry entry says and no more. `sentence` is the one sentence that may
 * be said about it; nothing else of the producer (window, tables, scores) is part of the answer.
 */
export const TrackRecordProducer = z.strictObject({
  id: ModelEntry.shape.id,
  version: ModelEntry.shape.version,
  state: ModelEntry.shape.state,
  gates: z.array(ModelGate),
  sentence: ModelEntry.shape.sentence,
  sources: z.array(ForecastSource).min(1),
});

export const TrackRecord = z.strictObject({
  /** Collecting while no producer may be shown; no score is part of the answer then. */
  state: z.literal("collecting"),
  /** The producers the track record scores, by id and newest version first. */
  producers: z.array(TrackRecordProducer),
});

/** A producer as the registry holds it, without its artefact; `shown` counts the statements that may be shown. */
export const ForecastModel = z.strictObject({
  id: ModelEntry.shape.id,
  version: ModelEntry.shape.version,
  kind: ModelEntry.shape.kind,
  title: ModelEntry.shape.title,
  state: ModelEntry.shape.state,
  sentence: ModelEntry.shape.sentence,
  window: ModelEntry.shape.window,
  gates: z.array(ModelGate),
  shown: Count,
  sources: z.array(ForecastSource).min(1),
});

/**
 * `GET /api/v1/forecasts/models`: the newest version of every producer in the model registry, whatever its state, so
 * a reader sees what is shown, what is collecting and what failed. No score and no artefact is part of the answer.
 */
export const ForecastModels = z.strictObject({ models: z.array(ForecastModel) });

export type ForecastModel = z.infer<typeof ForecastModel>;
export type ForecastModels = z.infer<typeof ForecastModels>;
export type WeatherDelayStatement = z.infer<typeof WeatherDelayStatement>;
export type WeatherDelayNotShownBin = z.infer<typeof WeatherDelayNotShownBin>;
export type WeatherDelayFile = z.infer<typeof WeatherDelayFile>;
export type WeatherDelay = z.infer<typeof WeatherDelay>;
export type WeatherDelayReason = (typeof WEATHER_DELAY_REASONS)[number];
export type TrackRecord = z.infer<typeof TrackRecord>;
export type TrackRecordProducer = z.infer<typeof TrackRecordProducer>;
export type ForecastSource = z.infer<typeof ForecastSource>;
