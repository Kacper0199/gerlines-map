import {
  REACH_MAX_MINUTES,
  REACH_MIN_MINUTES,
  REACH_PATH,
  ReachResponse,
} from "@gerlines/schema/reach";
import { z } from "zod";
import { json } from "../openapi/response.ts";
import { REACH_TURN_WAIT_MS } from "./turns.ts";

const ErrorBody = z.object({
  error: z.string(),
  message: z.string().optional(),
  issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
});

export function reachOpenApiPaths() {
  return {
    [REACH_PATH]: {
      get: {
        operationId: "reach",
        summary: "Every station reached by train from one station within a time",
        description: `Planned times only, from the DELFI timetable (CC BY 4.0, DELFI e.V.), searched by MOTIS from the quarter hour at or after \`at\`. The minutes of a station count the wait at the start and the router's change time at that station (2 or 5 minutes at nearly every station), so a journey there ends that much earlier. Walks between stops near each other count; stations reached on foot alone are left out. No stations can also mean that the timetable does not hold the day. Counts against the journeys limit; at most two searches run at once, one per client, and while both run a client waits in a line of two for at most ${REACH_TURN_WAIT_MS / 1000} s before router_busy; an answer is kept for half an hour by station and quarter hour.`,
        parameters: [
          {
            name: "from",
            in: "query",
            required: true,
            description: "DELFI feed stop id, the stopId of a search answer",
            schema: { type: "string", example: "de:06412:10" },
          },
          {
            name: "at",
            in: "query",
            required: false,
            description: "The instant the map shows, ISO 8601 with offset; default now",
            schema: { type: "string", example: "2026-11-13T15:30:00Z" },
          },
          {
            name: "maxMinutes",
            in: "query",
            required: false,
            schema: {
              type: "integer",
              minimum: REACH_MIN_MINUTES,
              maximum: REACH_MAX_MINUTES,
              default: REACH_MAX_MINUTES,
            },
          },
        ],
        responses: {
          "200": json(ReachResponse, "The stations, nearest first"),
          "400": json(ErrorBody, "invalid_request with the issues"),
          "404": json(ErrorBody, "stop_not_found"),
          "422": json(ErrorBody, "router_rejected"),
          "429": json(ErrorBody, "rate_limited or client_busy, with Retry-After"),
          "500": json(ErrorBody, "internal_error"),
          "503": json(
            ErrorBody,
            "not_configured, router_unavailable, or with Retry-After router_busy or search_unavailable (the station index is loading)",
          ),
        },
      },
    },
  };
}
