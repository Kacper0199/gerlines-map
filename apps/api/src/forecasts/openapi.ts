import {
  FORECAST_MODELS_PATH,
  ForecastModels,
  TRACK_RECORD_PATH,
  TrackRecord,
  WEATHER_DELAY_PATH,
  WeatherDelay,
} from "@gerlines/schema/forecasts";
import {
  DISRUPTION_DURATION_PATH,
  DisruptionDuration,
  NETWORK_OUTLOOK_PATH,
  NetworkOutlook,
  PUNCTUALITY_LINES_PATH,
  PUNCTUALITY_OUTLOOK_PATH,
  PunctualityLines,
  PunctualityOutlook,
  TRANSFER_SUCCESS_PATH,
  TransferSuccess,
} from "@gerlines/schema/outlooks";
import { z } from "zod";
import { json } from "../openapi/response.ts";

const ErrorBody = z.object({ error: z.string() });

const WEATHER_DELAY_TEXT = [
  "The statements of docs/weather-delay.md that may be shown, each in its fixed sentence.",
  "What this is: an association measured in past data: among arrivals at the same time of day, weekday type and half month (and Land, for Germany as a whole), how much more often trains were late when the nearest weather station measured this temperature or rain than when it measured the reference weather. No statement about snow depth, gusts or cold is served.",
  "What this is not: not a forecast: it uses the weather observed in the hour of the arrival, which nobody knows in advance, and it was not scored against anything. Not a cause: weather travels with other things the strata do not hold (storm damage elsewhere, staff shortage on a snow day, building works in summer, trains already late from far away), and a station's weather is not the weather along the route.",
  "The estimates and intervals (difference, blocks, paired) are differences to the reference bin, never a standardised level, in more late arrivals per 100 arrivals at the precision of the note (one decimal): the difference with its Newey-West 95 % interval across days, the 7-day block interval, and the paired difference to the placebo (the weather of 28 days earlier) in both views. holmP is the Holm-adjusted p-value over the 33 bins of the primary set, two significant digits. counts and referenceCounts are counts of arrivals and days (effective days and effective episodes by Kish's formula), not differences. window, rows and stations describe the data. One year of past data (2025-11-03 to 2026-10-31) at 616 DB stations, the 40 busiest of each Land: nothing is said about small stations and branch lines.",
  "Statements are served only while the model registry's entry (model) may be shown and lists them. The other bins of the primary set are under notShown with the gates each fails and no number, the exploratory classes by name.",
  "Without FORECAST_ARTEFACTS_DIR the route answers 503 not_configured. When the artefact at the registry's path is missing, invalid, or differs from the registry's entry, the answer says available false with the reason and holds no number but the registry's.",
].join(" ");

const TRACK_RECORD_TEXT = [
  "The public track record of docs/forecasting.md section 12 in its present state: collecting. No forecast of ours is shown and no score is part of the answer.",
  "producers lists each producer the track record will score, by id and newest version first, as the model registry holds it: its state, its gates as the scorer printed them (passed, failed, not_enough_data) or not_run, its sources, and in producers[].sentence the one sentence that may be said about it. What a producer's numbers are and are not is in that sentence and nowhere else in the answer.",
  "When the registry lets a producer be shown before a score table exists, the route answers 503 not_available rather than show it.",
].join(" ");

const OUTLOOK_RULE =
  "Served from a file written by gerlines-predict outlook and pinned by the model registry (model). When the registry's entry may not be shown the answer says available false with reason not_shown and holds the entry with its gates and its one sentence, and no number of the producer. When the file is missing, invalid or differs from the registry the answer says available false with that reason. Without FORECAST_ARTEFACTS_DIR the route answers 503 not_configured. What the numbers are and are not is in model.sentence.";

const NETWORK_OUTLOOK_TEXT = [
  "The share of observed rail arrivals under 6 minutes late per day, for Germany and per kind of train, as a forecast with a fan, as it stood for the instant shown (at, else now). quantiles holds the levels (5, 10, 25, 50, 75, 90, 95 %); each horizon holds its values, its usual value (the median of the 8 previous days of the same weekday type) and the scores of its test window.",
  "The origin (entities[].lastObserved) is the newest observed day that was complete before the instant, so nothing known only afterwards is served. A forecast one day ahead of a fresh origin is for the day of the instant itself (entities[].today); the day after the instant lies two days ahead (entities[].tomorrow). tomorrow names that day and how many days it lies after the origin, with reason before_series when no origin exists yet, beyond_series when it lies more than 14 days after the origin, and not_shown when no forecast for it may be shown. entities[].horizons holds only the horizons whose checks passed, entities[].notShown the others with their gates and no number.",
  "history is every observed day up to the origin, each with the forecast made the day before it (its 80 % range and median) where one exists and may be shown, null otherwise: the first months of the series have none, since the forecast needs earlier days to learn from. Misses stay visible.",
  OUTLOOK_RULE,
].join(" ");

const PUNCTUALITY_TEXT = [
  "The chance that an observed arrival is under 6 minutes late at one station (station, an EVA number) or on one line (line, a key from the lines route), per weekday (0 Monday to 6 Sunday, a nationwide holiday counts as Sunday), hour of the planned arrival in Europe/Berlin and kind of train. Exactly one of station and line.",
  "Each cell is the row cellColumns names: weekday, hour, chance, the observed arrivals and days it rests on, and the 8 in 10 range of the day's share (null where the cell has too few days or arrivals for one, minimum). A cell under the minimum sample is absent, never filled from a larger group.",
  "404 unknown_entity when the served file holds no such station or line.",
  OUTLOOK_RULE,
].join(" ");

const PUNCTUALITY_LINES_TEXT = [
  "The lines that have a punctuality grid: key, name, kind of train, the two most frequent end stations, the busiest station and the number of stations. A line is the group of runs of one line name that share stations, since the source carries no operator or route.",
  OUTLOOK_RULE,
].join(" ");

const TRANSFER_TEXT = [
  "The chance that a departure leaves at least needsMinutes after an arrival at the same station, by planned minutes between them (slack), the kinds of the arriving and the departing train and the size class of the station (sizes, stations).",
  "Without parameters: the table. cells[].chance holds one value per planned minute, null where the band of that minute may not be shown; cells[].bands holds per band the pairs, those with a cancelled train and the count per realised gap in whole minutes over gapGrid (both ends clipped), so the share for another needed time can be read.",
  "With planned, from, to and one of size, station (EVA number) or stop (a stop id of the timetable): lookup answers that one question, with reason outside_slack or not_shown when it has no chance. 404 unknown_stop for a stop id that leads to no EVA number, 400 invalid_query for any other combination.",
  "A pair with a cancelled train did not hold. Times are the operator's last reported ones in whole minutes; nothing is known about platforms or walking.",
  "table.tests holds how the cells did on the two tests: the archive tested the recipe, the table itself is fitted on the piebro months.",
  OUTLOOK_RULE,
].join(" ");

const DURATION_TEXT = [
  "How long trains at one station kept carrying one delay cause in the operator's messages: a run is three or more trains with that cause, never more than episode.gapMinutes apart, counted from its first to its last train.",
  "classes holds the causes and cause families whose checks passed, as a description of runs after they ended: the runs counted, the quantiles of their length in minutes and survival (the share of completed runs longer than so many minutes). A run counts only once it had three trains, so nothing here is a chance for a fault that has just begun. afterThirdTrain is the one chance: read at the moment the third train of a run has passed, the share of runs over within 60 more minutes and the quantiles of the minutes that remained; it was fitted and judged at other stations than the description, outside the 40 busiest of each Land, and does not carry over to those. So it is null unless the request says third_train=other_stations (the group as a whole, looking back) or names one of those stations with station (an EVA number); thirdTrain holds how many there are, their minimum traffic, the station asked for and applies, whether the reading holds there. It is also null for a class that did not pass. decay is null: it was withdrawn.",
  "notShown lists the judged classes that did not pass with their gates and no number. notShownByRule names what is never served: causes that involve persons.",
  OUTLOOK_RULE,
].join(" ");

const outlookResponses = (schema: z.ZodType) => ({
  "200": json(schema, "The answer, cached for 5 minutes (30 s while not available)"),
  "400": json(ErrorBody, "invalid_at or invalid_query"),
  "429": json(ErrorBody, "rate_limited, with Retry-After"),
  "500": json(ErrorBody, "internal_error: the answer broke its contract"),
  "503": json(ErrorBody, "not_configured, or forecasts_unavailable"),
});

/** OpenAPI path items of the outlook routes. */
export function outlooksOpenApiPaths() {
  return {
    [NETWORK_OUTLOOK_PATH]: {
      get: {
        operationId: "networkOutlook",
        summary: "The network's day ahead: share of arrivals on time, with a fan",
        description: NETWORK_OUTLOOK_TEXT,
        parameters: [
          {
            name: "at",
            in: "query",
            required: false,
            description: "The instant the screen shows, ISO 8601 with an offset",
            schema: { type: "string", format: "date-time" },
          },
        ],
        responses: outlookResponses(NetworkOutlook),
      },
    },
    [PUNCTUALITY_OUTLOOK_PATH]: {
      get: {
        operationId: "punctualityOutlook",
        summary: "Punctuality of a station or a line by weekday and hour",
        description: PUNCTUALITY_TEXT,
        parameters: [
          {
            name: "station",
            in: "query",
            required: false,
            description: "EVA number of the station",
            schema: { type: "string", pattern: "^[0-9]{1,9}$" },
          },
          {
            name: "line",
            in: "query",
            required: false,
            description: "Key of the line, from the lines route",
            schema: { type: "string", maxLength: 80 },
          },
        ],
        responses: {
          ...outlookResponses(PunctualityOutlook),
          "404": json(ErrorBody, "unknown_entity"),
        },
      },
    },
    [PUNCTUALITY_LINES_PATH]: {
      get: {
        operationId: "punctualityLines",
        summary: "The lines that have a punctuality grid",
        description: PUNCTUALITY_LINES_TEXT,
        responses: outlookResponses(PunctualityLines),
      },
    },
    [TRANSFER_SUCCESS_PATH]: {
      get: {
        operationId: "transferSuccess",
        summary: "Transfer success by planned minutes, train kinds and station size",
        description: TRANSFER_TEXT,
        parameters: ["planned", "from", "to", "size", "station", "stop"].map((name) => ({
          name,
          in: "query",
          required: false,
          schema: { type: "string" },
        })),
        responses: outlookResponses(TransferSuccess),
      },
    },
    [DISRUPTION_DURATION_PATH]: {
      get: {
        operationId: "disruptionDurations",
        summary: "How long trains at a station keep reporting a delay cause",
        description: DURATION_TEXT,
        parameters: [
          {
            name: "third_train",
            in: "query",
            required: false,
            description:
              "other_stations: the reading at the third train for the stations it was judged at",
            schema: { type: "string", enum: ["other_stations"] },
          },
          {
            name: "station",
            in: "query",
            required: false,
            description:
              "EVA number; the reading is served only when it was judged at this station",
            schema: { type: "string", pattern: "^[0-9]{1,9}$" },
          },
        ],
        responses: outlookResponses(DisruptionDuration),
      },
    },
  };
}

/** OpenAPI path items of the forecast routes. */
export function forecastsOpenApiPaths() {
  return {
    [WEATHER_DELAY_PATH]: {
      get: {
        operationId: "weatherDelay",
        summary: "Weather against delay: the statements the method allows",
        description: WEATHER_DELAY_TEXT,
        responses: {
          "200": json(WeatherDelay, "The answer, cached for 5 minutes (30 s while not available)"),
          "429": json(ErrorBody, "rate_limited, with Retry-After"),
          "500": json(ErrorBody, "internal_error: the answer broke its contract"),
          "503": json(ErrorBody, "not_configured, or forecasts_unavailable"),
        },
      },
    },
    ...outlooksOpenApiPaths(),
    [FORECAST_MODELS_PATH]: {
      get: {
        operationId: "forecastModels",
        summary: "Every forecast producer and its state, whether shown or not",
        description:
          "The newest version of every producer in the model registry: what is shown, what is collecting and what failed, each with its gates, their results and rules, and in models[].sentence the one sentence that may be said about it. shown counts the statements that may be shown. No score and no artefact is part of the answer. It needs no FORECAST_ARTEFACTS_DIR.",
        responses: {
          "200": json(ForecastModels, "The answer, cached for 5 minutes"),
          "429": json(ErrorBody, "rate_limited, with Retry-After"),
          "500": json(ErrorBody, "internal_error: the answer broke its contract"),
        },
      },
    },
    [TRACK_RECORD_PATH]: {
      get: {
        operationId: "trackRecord",
        summary: "The forecast track record, collecting",
        description: TRACK_RECORD_TEXT,
        responses: {
          "200": json(TrackRecord, "The answer, cached for 5 minutes"),
          "429": json(ErrorBody, "rate_limited, with Retry-After"),
          "500": json(ErrorBody, "internal_error: the answer broke its contract"),
          "503": json(ErrorBody, "not_available"),
        },
      },
    },
  };
}
