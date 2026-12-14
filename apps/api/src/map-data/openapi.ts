import {
  MAP_STATIONS_PATH,
  MAP_WARNINGS_PATH,
  MAP_WEATHER_PATH,
  MAP_WORKS_PATH,
  MapStations,
  MapWarnings,
  MapWeather,
  MapWorks,
} from "@gerlines/schema/map-data";
import { z } from "zod";
import { json } from "../openapi/response.ts";

const ErrorBody = z.object({
  error: z.string(),
  issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
});

const AT = {
  name: "at",
  in: "query",
  required: false,
  description:
    "The instant the map shows, ISO 8601 with offset; default now; up to seven days ahead",
  schema: { type: "string", example: "2026-11-12T20:00:00Z" },
};

const TIER = {
  name: "tier",
  in: "path",
  required: true,
  description: "1 main, 2 regional, 3 and 4 local",
  schema: { type: "integer", enum: [1, 2, 3, 4] },
};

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
      description,
      parameters,
      responses: {
        "200": json(schema, "The answer"),
        "400": json(ErrorBody, "invalid_request with the issues"),
        "404": json(ErrorBody, "not_found: no timetable version with station tiers is held"),
        "429": json(ErrorBody, "rate_limited, with Retry-After"),
        "503": json(ErrorBody, "not_configured, or signals_unavailable with Retry-After"),
      },
    },
  };
}

/** OpenAPI path items of the map layer routes (WP-13.2, WP-12.9). */
export function mapDataOpenApiPaths() {
  return {
    [MAP_STATIONS_PATH.replace(":tier", "{tier}")]: operation(
      "mapStations",
      "The stations of one tier for the map",
      "Every station of the tier in the timetable version that holds at the instant, busiest first, with the map zoom its mark appears from. Cached for an hour.",
      MapStations,
      [TIER, AT],
    ),
    [MAP_WARNINGS_PATH]: operation(
      "mapWarnings",
      "Weather warnings in force as areas",
      "The DWD warnings in force at the instant as known then, each with its unchanged texts, source line and simplified area, and one merged outline per level. Cells whose outline may not be drawn are counted, never drawn.",
      MapWarnings,
      [AT],
    ),
    [MAP_WEATHER_PATH]: operation(
      "mapWeather",
      "Hourly weather at the DWD sites",
      "Temperature, strongest gust and precipitation of the newest DWD hour held at or up to three hours before the instant. The hours come from DWD's published station files, so the newest days may be missing.",
      MapWeather,
      [AT],
    ),
    [MAP_WORKS_PATH]: operation(
      "mapWorks",
      "Construction works and disruptions on the track",
      "What the newest recorded answers of strecken.info (DB InfraGO) and VRR said at or before the instant, with kind, period, effects and the line or the points. Nothing is served for an instant without a recent answer (covered is false). Free texts and everything that may involve persons are left out.",
      MapWorks,
      [AT],
    ),
  };
}
