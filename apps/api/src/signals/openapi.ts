import {
  AreaWarnings,
  STATION_FACILITIES_PATH,
  STATION_FORECAST_PATH,
  STATION_NOTICES_PATH,
  STATION_WARNINGS_PATH,
  STATION_WEATHER_PATH,
  StationFacilities,
  StationForecast,
  StationNotices,
  StationWarnings,
  StationWeather,
  TRAIN_NOTICES_PATH,
  TrainNotices,
  WARNINGS_PATH,
} from "@gerlines/schema/signals";
import { z } from "zod";
import { json } from "../openapi/response.ts";

const ErrorBody = z.object({
  error: z.string(),
  issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
});

const NOTE =
  "Nothing that became known after at (default now) is served. Every answer names its sources with licence, the exact attribution line and when the newest row became known, and a coverage note: no processor runs live yet, so the tables are filled by replays of the recordings (filledBy replay, live false). Rows of a source that may not be shown are never in an answer.";

function query(name: string, description: string, example?: string) {
  return {
    name,
    in: "query",
    required: false,
    description,
    schema: { type: "string", ...(example ? { example } : {}) },
  };
}

const ID = {
  name: "id",
  in: "path",
  required: true,
  description: "Station (stop place) or trip instance UUID",
  schema: { type: "string", format: "uuid" },
};
const AT = query(
  "at",
  "The instant, ISO 8601 with offset; default now; up to seven days ahead",
  "2026-11-12T20:00:00Z",
);

function operation(
  operationId: string,
  summary: string,
  description: string,
  schema: z.ZodType,
  parameters: object[],
) {
  return {
    get: {
      operationId,
      summary,
      description: `${description} ${NOTE}`,
      parameters,
      responses: {
        "200": json(schema, "The answer, cached for 30 s"),
        "400": json(ErrorBody, "invalid_request with the issues"),
        "404": json(ErrorBody, "not_found: no such station or trip instance"),
        "429": json(ErrorBody, "rate_limited, with Retry-After"),
        "503": json(ErrorBody, "not_configured, or signals_unavailable with Retry-After"),
      },
    },
  };
}

const openApiPath = (path: string) => path.replace(/:(\w+)/g, "{$1}");

/** OpenAPI path items of the signal and weather routes (WP-12.8a). */
export function signalsOpenApiPaths() {
  return {
    [openApiPath(STATION_WARNINGS_PATH)]: operation(
      "stationWarnings",
      "Official warnings in force at a station",
      "DWD, NINA and LHP warnings through the station's own warn cell, a cell within 250 m (near) or an LHP area, with the height rule, each language held unchanged beside its source line.",
      StationWarnings,
      [ID, AT],
    ),
    [WARNINGS_PATH]: operation(
      "areaWarnings",
      "Warn cells and areas with warnings in force",
      "Give land (DE-BY), bbox (west,south,east,north) or both. Measured on 2026-11-12: about 0.2 KB a cell and 1.7 to 1.9 KB a warning (two languages) without geometry, 140 KB for all of Germany with 615 cells and 18 warnings; at most 5000 areas (the first by kind and id, size.truncated true past it, about 1 MB at the cap); with geometry=true about 0.4 KB more a cell, at most 2000 cells (refused above, before any outline is built), only where our copy may be drawn. land is one of the 16 Land codes.",
      AreaWarnings,
      [
        query("land", "Land code such as DE-NW"),
        query("bbox", "west,south,east,north in degrees"),
        query("geometry", "true for GeoJSON outlines"),
        AT,
      ],
    ),
    [openApiPath(STATION_NOTICES_PATH)]: operation(
      "stationNotices",
      "IRIS notices of a station",
      "Notices of the stops planned from an hour before at to minutes after it (default 120, at most 360); a cause that involves persons, in any version of its message, as one neutral row per station, train and planned time. Notices are read as known at the earlier of at and now: a future at gives the notices known now for the trains planned around it, and a neutral row appears only from the quarter hour after the first sighting of its persons version; an ordinary version of such a message is never served. No notice carries an id of the source; use the position in the list within one answer. What a live poller can still learn: that a notice of a train changed class at some minute between two polls (an ordinary notice disappears, a neutral row appears at the next quarter hour); the live processor of a later package folds persons versions before it publishes.",
      StationNotices,
      [ID, AT, query("minutes", "Minutes after at, 1 to 360")],
    ),
    [openApiPath(TRAIN_NOTICES_PATH)]: operation(
      "trainNotices",
      "IRIS notices linked to a trip instance",
      "Only notices the link pass of ADR-0015 tied to the train, with the method: train_number, or stops_and_times for a train IRIS names no number for (FlixTrain on the recorded days), which an interface may leave out. A link is read per stop of the train and served from the quarter hour after it was known (the first answer after which the match, read as the answers fetched by then said, no longer changed), as of the earlier of at and now. A stop whose run was chosen only by the kind IRIS names, or between trains the matcher cannot tell apart, is not linked, and neither is one whose station the run does not call at; a stop whose train calls at more of the trip's known stops than any other train is linked. A notice whose cause involves persons stands on a train only when the links of its stop are all by train number, as one neutral row with the persons rule of the station route; that avoids claiming a weak link for it and does not hide the stop. reach: of the notices of a class recorded at our stations for trains that started on the train's day, how many are attached to a timetable train by its number or by stops and times (the others appear only on the station board), for the whole network, without the neutral class, as counted when the pass last ran. The rows are a replay of recorded answers until a live processor writes links. The train's day is its IRIS start date: the date of its links, else the Berlin date of its departure from its origin. While the link pass has not read that day the coverage reason is no_links_yet and reach is null.",
      TrainNotices,
      [ID, AT],
    ),
    [openApiPath(STATION_FACILITIES_PATH)]: operation(
      "stationFacilities",
      "Lift and escalator states of a station",
      "Each lift and escalator of the station's DB station number in its newest state at or before at.",
      StationFacilities,
      [ID, AT],
    ),
    [openApiPath(STATION_WEATHER_PATH)]: operation(
      "stationWeather",
      "The hourly weather at a station",
      "Temperature, precipitation, gusts and snow depth of one DWD hour at the band or nearest site; only status value carries a number. With at, nothing that became known after it; without at, every file held.",
      StationWeather,
      [
        ID,
        AT,
        query(
          "hour",
          "The end of the DWD hour in UTC, a whole hour at or before at",
          "2026-11-11T20:00:00Z",
        ),
      ],
    ),
    [openApiPath(STATION_FORECAST_PATH)]: {
      get: {
        operationId: "stationForecast",
        summary: "DWD's point forecast for a station",
        description:
          "DWD MOSMIX_L at the station's point: the nearest MOSMIX point within 30 km whose height lies within 300 m of the station's ground height, else the nearest within 30 km (the rule of the observation sites). Hourly steps from the first at or after now (its hour values, precipitation, gusts, sunshine and weather code, cover the hour now falls in): temperature, precipitation and its probability, wind, gusts, cloud cover, visibility, sunshine and the significant weather code, converted only in unit; a value DWD leaves out is null. run.issuedAt is the run's issue time, what the forecast is as of. The file is read from DWD on request and held until a newer run can exist (issued every six hours), then asked again at most every 15 minutes; a failed request is not repeated for 15 minutes, or 5 for a point with no run held. Status stale when the held run is served though a newer one may exist (the newest request failed or the request budget was used up) or the run is more than 12 hours old; unavailable when no run is held and none could be read; no_point when no MOSMIX point is within 30 km; no_position when the station has no coordinates. One API process sends DWD at most 30 requests a minute, shared by every client: a client asking for many stations in turn can use it up for a minute, after which points not yet held answer unavailable and due points stale; the per-client limit of 60 requests a minute does not prevent this. The sources block carries DWD's licence and the line Quelle: Deutscher Wetterdienst, to stand beside the forecast. No at: a forecast is served only as known now.",
        parameters: [ID, query("hours", "Hours of forecast, 1 to 240, default 48", "48")],
        responses: {
          "200": json(StationForecast, "The answer, cached for 30 s"),
          "400": json(ErrorBody, "invalid_request with the issues"),
          "404": json(ErrorBody, "not_found: no such station"),
          "429": json(ErrorBody, "rate_limited, with Retry-After"),
          "503": json(
            ErrorBody,
            "not_configured (no signals database or no User-Agent settings), or signals_unavailable with Retry-After",
          ),
        },
      },
    },
  };
}
