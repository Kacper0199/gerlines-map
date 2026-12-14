import { StationAnswer } from "@gerlines/schema/search";
import { z } from "zod";
import { defineTool, type RunScope } from "../tool.ts";
import { blockSources, NO_SOURCES, SOURCES, stationHandle } from "./common.ts";
import { StationSummary, stationSummary } from "./find.ts";

export const STATION_ROUTE = "/api/v1/stations/{id}";

export function stationPath(id: string): string {
  return `/api/v1/stations/${encodeURIComponent(id)}`;
}

/** Reads one station of the search index, with the sources it was read from. */
export async function readStation(scope: RunScope, id: string): Promise<StationAnswer> {
  return scope.read(StationAnswer, STATION_ROUTE, stationPath(id));
}

export const station = defineTool({
  name: "station",
  description: [
    "Read one station by its handle (S1) from an earlier result: its name, EVA number, the lines and the number of trains that call there on today's timetable day, and whether the journey planner can start or end there.",
    "Use it when a station handle came from a train or journey result and you need these facts; for punctuality use stats with scope station.",
    "Takes one S handle (station) from find, train_status, stats or the station the viewer has open; any other handle is refused as wrong_handle_kind.",
  ].join(" "),
  input: z.strictObject({ station: stationHandle.describe("Station handle such as S1") }),
  data: StationSummary,
  budget: { typicalChars: 800, worstChars: 800, ceilingChars: 5_539 },
  sources: SOURCES.station,
  async run(input, scope) {
    const entry = scope.resolve(input.station, "station", "station");
    const answer = await readStation(scope, entry.id);
    return {
      data: stationSummary(answer, scope.ledger),
      source: { ...NO_SOURCES, ...blockSources(answer.sources, SOURCES.station) },
    };
  },
});
