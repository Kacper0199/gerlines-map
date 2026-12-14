import { DAY_RIBBON_PATH, DayRibbon } from "@gerlines/schema/day-ribbon";
import { LineProfile, LineTrips } from "@gerlines/schema/line-runs";
import { LINES_PATH, LineDetail, LinesAnswer } from "@gerlines/schema/lines";
import {
  RUNNING_TRAINS_PATH,
  RunningTrains,
  STATIONS_PATH,
  StationsAnswer,
} from "@gerlines/schema/pickers";
import { SECTION_FASTEST_PATH, SectionFastest } from "@gerlines/schema/section-speed";
import { StationBoard } from "@gerlines/schema/station-board";
import { z } from "zod";
import { lineProfileQuery, lineQuery, linesQuery, sectionFastestQuery } from "../lines/routes.ts";
import { json } from "../openapi/response.ts";
import { dayRibbonQuery } from "../ribbon/routes.ts";
import { runningTrainsQuery, stationBoardQuery, stationsQuery } from "./routes.ts";

const ErrorBody = z.object({
  error: z.string(),
  issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
});

const AT = {
  name: "at",
  in: "query",
  required: false,
  description:
    "ISO 8601 instant with its offset: the answer as known then; now when left out. From 2000 to seven days ahead",
  schema: { type: "string", format: "date-time" },
};

/** The parameters of a route from its query schema, its `at` first; `id` is the one in the path. */
function parameters(query: z.ZodType) {
  const { properties = {}, required = [] } = z.toJSONSchema(query, { io: "input" }) as {
    properties?: Record<string, { description?: string }>;
    required?: string[];
  };
  const described = Object.entries(properties).map(([name, { description, ...schema }]) => ({
    name,
    in: name === "id" ? "path" : "query",
    required: name === "id" || required.includes(name),
    ...(description === undefined ? {} : { description }),
    schema,
  }));
  const path = described.filter((parameter) => parameter.in === "path");
  return [...path, AT, ...described.filter((parameter) => parameter.in === "query")];
}

function operation(
  operationId: string,
  summary: string,
  description: string,
  query: z.ZodType,
  answer: z.ZodType,
) {
  return {
    get: {
      operationId,
      summary,
      description,
      parameters: parameters(query),
      responses: {
        "200": json(answer, "The answer with its sources"),
        "400": json(ErrorBody, "invalid_request"),
        "404": json(
          ErrorBody,
          "not_found, or no_timetable when no loaded timetable covers the day",
        ),
        "429": json(ErrorBody, "rate_limited, with Retry-After"),
        "500": json(ErrorBody, "internal_error: the answer broke its contract"),
        "503": json(ErrorBody, "not_configured, or boards_unavailable with Retry-After"),
      },
    },
  };
}

const BOARD_TEXT =
  "Rows from the timetable of the day with the recorded realtime as known at at: scheduled and predicted time, platform and changed platform, cancelled and added calls, the end the train still serves, the stops between, the train's trip instance id and the cause classes noticed at the call. A row is in the window when its scheduled or predicted time is. A cause that involves persons is the one neutral class. The rows follow one realtime source per train, the one the live map's rule picks, named in the sources block.";
const LINES_TEXT =
  "The lines of the timetable as people know them (RE 1, S 3, ICE 11): trips of one name that share their stops, whichever operators run them. Filters by category, Land, operator and text; the facets count the lines beside each choice.";
const LINE_TEXT =
  "The line with one or two directions: the stops of its most frequent full run with the distance along the track, typical times and the share of trips that call, the simplified track, headway, first and last departure, and the runs that differ. Takes the line id of search too.";
const PROFILE_TEXT =
  "Per section between neighbouring stops: the median, 10th and 90th percentile of the delay change, the share of runs that lose at least a minute, the median delay, and the scheduled and observed speed, from the observed legs of the service days up to at. Figures below the minimum number of runs are null with the number of runs.";
const TRIPS_TEXT =
  "Every trip of the line on the service day of at for a time-distance diagram: planned times and the times known at at per stop, as seconds of the day, on the stops of direction 0 with their distance.";
const FASTEST_TEXT =
  "The run time between two neighbouring stops that at least three recorded runs reached in the 28 service days up to at, with the runs and days behind it, and null below 20 runs. Runs under three quarters of the timetable's time are left out as errors of their source. A recorded time, not a speed limit; the length of the track is not in the answer.";
const RUNNING_TEXT =
  "The trains between their first departure and their last arrival at at, with delay and next stop, for a picker: filters, facets, sort orders and pages.";
const STATIONS_TEXT =
  "The stations of the timetable with their trains of the service day, by size (tier, long-distance trains, trains) or by name, by Land and text, in pages.";

const RIBBON_TEXT =
  "Per quarter hour of a Berlin day the trains under way, those of them with recorded times and those at least 6 minutes late at the last call passed, with the marks of the day: the first warning of a kind and level of Deutscher Wetterdienst beginning and the last one ending anywhere in Germany, and up to three hours in which the late share rose by 3 points or more. Trains without recorded times count by the timetable. A quarter hour after at, or without a recorded answer of a nationwide feed, is null.";

/** OpenAPI path items of the board, line and picker routes. */
export function boardsOpenApiPaths() {
  return {
    "/api/v1/stations/{id}/board": operation(
      "stationBoard",
      "Departures or arrivals of a station as known at an instant",
      BOARD_TEXT,
      stationBoardQuery,
      StationBoard,
    ),
    [STATIONS_PATH]: operation(
      "stations",
      "The stations of the timetable, page by page",
      STATIONS_TEXT,
      stationsQuery,
      StationsAnswer,
    ),
    [RUNNING_TRAINS_PATH]: operation(
      "runningTrains",
      "The trains running at an instant",
      RUNNING_TEXT,
      runningTrainsQuery,
      RunningTrains,
    ),
    [LINES_PATH]: operation(
      "lines",
      "The lines of the timetable with filters",
      LINES_TEXT,
      linesQuery,
      LinesAnswer,
    ),
    "/api/v1/lines/{id}": operation(
      "line",
      "One line with its directions, stops and track",
      LINE_TEXT,
      lineQuery,
      LineDetail,
    ),
    "/api/v1/lines/{id}/profile": operation(
      "lineProfile",
      "Delay change and speed per section of a line",
      PROFILE_TEXT,
      lineProfileQuery,
      LineProfile,
    ),
    "/api/v1/lines/{id}/trips": operation(
      "lineTrips",
      "The trips of a line on a day, planned and actual",
      TRIPS_TEXT,
      lineQuery,
      LineTrips,
    ),
    [SECTION_FASTEST_PATH]: operation(
      "sectionFastest",
      "The fastest recorded run time between two neighbouring stops",
      FASTEST_TEXT,
      sectionFastestQuery,
      SectionFastest,
    ),
    [DAY_RIBBON_PATH]: operation(
      "dayRibbon",
      "Running trains and the late share of a day by quarter hour",
      RIBBON_TEXT,
      dayRibbonQuery,
      DayRibbon,
    ),
  };
}
