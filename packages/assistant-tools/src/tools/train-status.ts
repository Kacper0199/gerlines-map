import {
  type ForecastStop,
  type TrainDetail,
  TrainDetail as TrainDetailSchema,
  type TrainStop,
  trainDetailPath,
  VEHICLE_LAYERS,
} from "@gerlines/schema";
import { z } from "zod";
import { berlinTime, berlinTimeOrNull, percent, tenthOrNull, wholeMinutes } from "../format.ts";
import type { HandleRegistry } from "../ledger.ts";
import type { TrainSource } from "../result.ts";
import { table } from "../table.ts";
import { asThirdParty, dataText, name, nameOrNull, ownText, shortOrNull } from "../text.ts";
import { defineTool, type SourcePart } from "../tool.ts";
import {
  berlinInstant,
  CATEGORY_TEXT,
  category,
  count,
  operatorIdOf,
  percentage,
  routeTrainNumber,
  SOURCES,
  serviceDay,
  shortName,
  stationHandle,
  TIME_TEXT,
  tenths,
  thirdPartyName,
  trainHandle,
} from "./common.ts";

export const TRAIN_ROUTE = "/api/v1/trains/{id}";
export const TRAIN_STOPS_DEFAULT = 10;
export const TRAIN_STOPS_MAX = 20;
/** Calls at the asked station shown at most (a loop line can call twice). */
const STATION_CALLS_MAX = 2;
const ROWS_MAX = TRAIN_STOPS_MAX + 2 + STATION_CALLS_MAX;

const TrainInput = z.strictObject({
  train: trainHandle.describe("Train handle such as T1, from find or journeys"),
  stopsFrom: z
    .int()
    .min(0)
    .max(999)
    .optional()
    .describe("Show stops from this stop index on; around the train's position when left out"),
  stopsLimit: z
    .int()
    .min(1)
    .max(TRAIN_STOPS_MAX)
    .optional()
    .describe(`Most stops in the window, ${TRAIN_STOPS_DEFAULT} when left out`),
  station: stationHandle
    .optional()
    .describe("Also show the stop at this station, when the train calls there"),
});

const StopTime = z.strictObject({
  scheduled: berlinInstant,
  predicted: berlinInstant
    .nullable()
    .describe("Expected time from the live feed; null without one"),
  delayMinutes: z
    .int()
    .nullable()
    .describe("Predicted minus scheduled, whole minutes; null without a prediction"),
});

const StopForecast = z.strictObject({
  expectedDelayMinutes: z.int(),
  upperDelayMinutes: z.int().describe("The arrival delay 8 in 10 such runs stay under"),
  stopsAhead: z.int().positive(),
  level: z.enum(["train", "stop", "category"]).describe("How specific the history behind it is"),
  runs: z.int().positive().describe("Runs of history behind it"),
  basis: z
    .enum(["feed_plus_spread", "b1"])
    .describe("feed_plus_spread: the feed's prediction plus history's spread; b1: history only"),
});

const StopRow = z.strictObject({
  index: count,
  name: thirdPartyName,
  station: stationHandle,
  arrival: StopTime.nullable().describe("Null at the first stop"),
  departure: StopTime.nullable().describe("Null at the last stop"),
  platformScheduled: shortName.nullable(),
  platformActual: shortName.nullable().describe("Platform the live feed gives; null without one"),
  cancelled: z.boolean(),
  passed: z.boolean().describe("Already passed at asOf"),
  prediction: z
    .enum(["explicit", "propagated"])
    .nullable()
    .describe(
      "explicit: the feed predicted this stop; propagated: carried on from an earlier stop",
    ),
  forecast: StopForecast.nullable().describe("Forecast from history; never a measured value"),
});

const NamedStop = z.strictObject({ index: count, name: thirdPartyName }).nullable();

const TrainData = z.strictObject({
  train: z.strictObject({
    train: trainHandle,
    category,
    productName: shortName.nullable(),
    line: shortName.nullable(),
    trainNumber: shortName.nullable(),
    operator: thirdPartyName.nullable(),
    headsign: thirdPartyName.nullable(),
    destination: thirdPartyName,
    destinationStation: stationHandle,
    serviceDate: serviceDay,
    foreign: z.boolean(),
    added: z.boolean().describe("Not in the timetable, added by the operator"),
    cancelled: z.boolean().describe("The whole run is cancelled"),
  }),
  asOf: berlinInstant.describe("The moment this state describes"),
  realtime: z.boolean().describe("False: timetable only, no live data for this run"),
  delayMinutes: z.int().nullable().describe("The delay the map card shows, whole minutes"),
  delayBasis: z
    .enum(["stop", "current"])
    .nullable()
    .describe(
      "stop: the prediction at the next stop; current: the delay now, the next stop has none",
    ),
  currentDelayMinutes: z.int().nullable(),
  predictionChangedAt: berlinInstant.nullable(),
  position: z.strictObject({
    lastPassed: NamedStop,
    next: NamedStop,
  }),
  mapShape: z.strictObject({
    available: z.boolean(),
    missingReason: z.enum(["low_quality", "unmeasured", "no_shape"]).nullable(),
  }),
  stopsTotal: count,
  nextStopsFrom: count.nullable().describe("Pass as stopsFrom to see the stops after the window"),
  stops: table(StopRow, ROWS_MAX),
  forecast: z
    .strictObject({
      method: ownText(40).describe("The forecast model, such as b1-change"),
      fromStopIndex: count,
      fromDelayMinutes: z.int(),
      upperQuantilePercent: percentage,
      trainedFrom: z
        .string()
        .max(7)
        .regex(/^\d{4}-\d{2}$/),
      trainedTo: z
        .string()
        .max(7)
        .regex(/^\d{4}-\d{2}$/),
      stopsWithForecast: count,
    })
    .nullable(),
  vehicle: z
    .strictObject({
      series: thirdPartyName,
      br: shortName.nullable().describe("Baureihe number or numbers"),
      variant: thirdPartyName.nullable(),
      units: z.int().positive().nullable(),
      cars: z.int().positive().nullable(),
      lengthMetres: tenths(z.number().positive().max(1000)).nullable(),
      layer: z.enum(VEHICLE_LAYERS).describe("How the vehicle was identified, L0 strongest"),
      confidencePercent: percentage,
      source: thirdPartyName,
      ruleEnded: serviceDay
        .optional()
        .describe(
          "Set when the fleet rule behind the vehicle ended on this day and is carried over until the new timetable is read: likely, not confirmed",
        ),
    })
    .nullable(),
});

type Row = z.infer<typeof StopRow>;

function stopTime(
  scheduled: string | null,
  predicted: string | null,
  delaySeconds: number | null,
): z.infer<typeof StopTime> | null {
  if (scheduled === null) return null;
  return {
    scheduled: berlinTime(scheduled),
    predicted: berlinTimeOrNull(predicted),
    delayMinutes: wholeMinutes(delaySeconds),
  };
}

function forecastOf(stop: ForecastStop | undefined): z.infer<typeof StopForecast> | null {
  if (stop === undefined) return null;
  return {
    expectedDelayMinutes: stop.expectedDelayMinutes,
    upperDelayMinutes: stop.upperDelayMinutes,
    stopsAhead: stop.stopsAhead,
    level: stop.level,
    runs: stop.runs,
    basis: stop.basis ?? "b1",
  };
}

function rowOf(
  stop: TrainStop,
  detail: TrainDetail,
  forecasts: ReadonlyMap<number, ForecastStop>,
  ledger: HandleRegistry,
): Row {
  const lastPassed = detail.progress.lastPassedIndex;
  return {
    index: stop.index,
    name: name(stop.name),
    station: ledger.register({ kind: "station", id: stop.stopPlaceId, label: name(stop.name) }),
    arrival: stopTime(stop.scheduledArrival, stop.predictedArrival, stop.arrivalDelaySeconds),
    departure: stopTime(
      stop.scheduledDeparture,
      stop.predictedDeparture,
      stop.departureDelaySeconds,
    ),
    platformScheduled: shortOrNull(stop.platformScheduled),
    platformActual: shortOrNull(stop.platformActual),
    cancelled: stop.cancelled,
    passed: lastPassed !== null && stop.index <= lastPassed,
    prediction: stop.prediction,
    forecast: forecastOf(forecasts.get(stop.index)),
  };
}

interface Window {
  readonly positions: number[];
  readonly nextFrom: number | null;
}

/** Array positions to show: the window, the first and last stop, and the asked station's stops. */
export function stopWindow(
  detail: TrainDetail,
  options: { from?: number | undefined; limit: number; stationId?: string | undefined },
): Window {
  const { stops } = detail;
  const anchorIndex =
    options.from ?? detail.progress.lastPassedIndex ?? detail.progress.nextIndex ?? 0;
  const found = stops.findIndex((stop) => stop.index >= anchorIndex);
  const start = found === -1 ? Math.max(0, stops.length - options.limit) : found;
  const end = Math.min(stops.length, start + options.limit);
  const chosen = new Set<number>([0, stops.length - 1]);
  for (let position = start; position < end; position += 1) chosen.add(position);
  if (options.stationId !== undefined) {
    const calls = stops.flatMap((stop, position) =>
      stop.stopPlaceId === options.stationId ? [position] : [],
    );
    for (const position of calls.slice(0, STATION_CALLS_MAX)) chosen.add(position);
  }
  const nextStop = stops.slice(end).find((_, offset) => !chosen.has(end + offset));
  return {
    positions: [...chosen].sort((a, b) => a - b),
    nextFrom: nextStop?.index ?? null,
  };
}

function namedStop(detail: TrainDetail, index: number | null): z.infer<typeof NamedStop> {
  if (index === null) return null;
  const stop = detail.stops.find((candidate) => candidate.index === index);
  return stop ? { index, name: name(stop.name) } : null;
}

function sourcesOf(detail: TrainDetail): SourcePart {
  const { provenance } = detail;
  const text = (value: string, max: number) => asThirdParty(dataText(value, max));
  const sources: TrainSource[] = [
    {
      role: "data",
      name: text(provenance.sourceName, 200),
      attribution: text(provenance.attribution, 300),
      licence: provenance.licence?.id ?? null,
      licenceUrl: provenance.licence?.url ?? null,
      holders: (provenance.holders ?? [])
        .slice(0, 4)
        .map((holder) => text(`${holder.name} (${holder.role})`, 200)),
    },
  ];
  if (detail.forecast) {
    sources.push({
      role: "forecast",
      name: text(detail.forecast.sourceName, 200),
      attribution: text(detail.forecast.attribution, 300),
      licence: detail.forecast.licence.id,
      licenceUrl: detail.forecast.licence.url,
      holders: [],
    });
  }
  if (detail.vehicle) {
    sources.push({
      role: "vehicle",
      name: text(detail.vehicle.sourceName ?? detail.vehicle.source, 200),
      attribution: null,
      licence: null,
      licenceUrl: null,
      holders: [],
    });
  }
  const observed = provenance.kind === "realtime" ? provenance.feedObservedAt : null;
  return {
    dataTime: berlinTimeOrNull(observed),
    dataTimeKind: observed === null ? "none" : "feed_observed",
    sourcesInAnswer: true,
    sources,
  };
}

export function trainData(
  detail: TrainDetail,
  ledger: HandleRegistry,
  options: { from?: number | undefined; limit: number; stationId?: string | undefined },
): z.infer<typeof TrainData> {
  const forecasts = new Map((detail.forecast?.stops ?? []).map((stop) => [stop.index, stop]));
  const window = stopWindow(detail, options);
  const vehicle = detail.vehicle;
  return {
    train: {
      train: ledger.register({
        kind: "train",
        id: detail.tripInstanceId,
        label: name(detail.trainNumber ?? detail.line ?? detail.destination.name),
        number: routeTrainNumber(detail.trainNumber),
        category: detail.category,
        operatorId: operatorIdOf(detail.operator?.id),
        operatorName: detail.operator ? dataText(detail.operator.name) : null,
      }),
      category: detail.category,
      productName: shortOrNull(detail.productName),
      line: shortOrNull(detail.line),
      trainNumber: shortOrNull(detail.trainNumber),
      operator: nameOrNull(detail.operator?.name),
      headsign: nameOrNull(detail.headsign),
      destination: name(detail.destination.name),
      destinationStation: ledger.register({
        kind: "station",
        id: detail.destination.stopPlaceId,
        label: name(detail.destination.name),
      }),
      serviceDate: detail.serviceDate,
      foreign: detail.foreign,
      added: detail.added,
      cancelled: detail.cancelled,
    },
    asOf: berlinTime(detail.asOf),
    realtime: detail.provenance.kind === "realtime",
    delayMinutes: wholeMinutes(detail.delaySeconds),
    delayBasis: detail.delayBasis ?? null,
    currentDelayMinutes: wholeMinutes(detail.currentDelaySeconds),
    predictionChangedAt: berlinTimeOrNull(detail.provenance.predictionChangedAt),
    position: {
      lastPassed: namedStop(detail, detail.progress.lastPassedIndex),
      next: namedStop(detail, detail.progress.nextIndex),
    },
    mapShape: { available: detail.geometry.available, missingReason: detail.geometry.reason },
    stopsTotal: detail.stops.length,
    nextStopsFrom: window.nextFrom,
    stops: window.positions.flatMap((position) => {
      const stop = detail.stops[position];
      return stop ? [rowOf(stop, detail, forecasts, ledger)] : [];
    }),
    forecast: detail.forecast
      ? {
          method: detail.forecast.method,
          fromStopIndex: detail.forecast.fromIndex,
          fromDelayMinutes: detail.forecast.fromDelayMinutes,
          upperQuantilePercent: percent(detail.forecast.upperQuantile),
          trainedFrom: detail.forecast.trainedFrom,
          trainedTo: detail.forecast.trainedTo,
          stopsWithForecast: detail.forecast.stops.length,
        }
      : null,
    vehicle: vehicle
      ? {
          series: name(vehicle.seriesName),
          br: shortOrNull(vehicle.br),
          variant: nameOrNull(vehicle.variant),
          units: vehicle.units,
          cars: vehicle.cars,
          lengthMetres: tenthOrNull(vehicle.lengthMetres),
          layer: vehicle.layer,
          confidencePercent: percent(vehicle.confidence),
          source: name(vehicle.sourceName ?? vehicle.source),
          ...(vehicle.ruleEnded ? { ruleEnded: vehicle.ruleEnded } : {}),
        }
      : null,
  };
}

export const trainStatus = defineTool({
  name: "train_status",
  description: [
    "The live state of one train run by its handle (T1): delay, where it is (between the last passed and the next stop), stops with scheduled and predicted times, platforms, cancellations, the forecast for the stops ahead, and the vehicle when known.",
    "Say where a train is as 'between A and B' from position; never give coordinates. delayMinutes is what the map card shows.",
    "realtime false means timetable times only: say there is no live data, not that it is on time.",
    "The stops list is a window (around the position by default) plus the first and the last stop; stopsTotal says how many there are, nextStopsFrom pages on, station adds a stop of interest.",
    "A forecast comes from history and is labelled as one; never present it as a measurement.",
    "not_found means the train is neither running nor recent; unavailable means the live engine is down.",
    "Takes a T handle (train, from find, journeys or the train the viewer has open) and, as station, an S handle; any other handle is refused as wrong_handle_kind.",
    CATEGORY_TEXT,
    TIME_TEXT,
  ].join(" "),
  input: TrainInput,
  data: TrainData,
  budget: { typicalChars: 4_000, worstChars: 8_000, ceilingChars: 26_431 },
  sources: SOURCES.trainStatus,
  async run(input, scope) {
    const entry = scope.resolve(input.train, "train", "train");
    const stationId = input.station
      ? scope.resolve(input.station, "station", "station").id
      : undefined;
    const detail = await scope.read(TrainDetailSchema, TRAIN_ROUTE, trainDetailPath(entry.id));
    return {
      data: trainData(detail, scope.ledger, {
        from: input.stopsFrom,
        limit: input.stopsLimit ?? TRAIN_STOPS_DEFAULT,
        stationId,
      }),
      source: sourcesOf(detail),
    };
  },
});
