import type { ToolDefinition } from "../tool.ts";
import { dataStatus } from "./data-status.ts";
import { find } from "./find.ts";
import { journeyReliability } from "./journey-reliability.ts";
import { journeys } from "./journeys.ts";
import { lineProfile, lines, runningTrains, stationBoard } from "./map-live.ts";
import { disruptionDurations, outlook, warnings } from "./map-signals.ts";
import { segmentProfile } from "./segment-profile.ts";
import { station } from "./station.ts";
import { stats } from "./stats.ts";
import { trainStatus } from "./train-status.ts";

export {
  dataStatus,
  disruptionDurations,
  find,
  journeyReliability,
  journeys,
  lineProfile,
  lines,
  outlook,
  runningTrains,
  segmentProfile,
  station,
  stationBoard,
  stats,
  trainStatus,
  warnings,
};

/** Every tool, in the fixed order a model adapter lists them (a stable prefix caches). */
export const TOOLS: readonly ToolDefinition[] = [
  find,
  station,
  trainStatus,
  stats,
  segmentProfile,
  journeys,
  journeyReliability,
  dataStatus,
];

/**
 * The tools over the routes that read at the instant the map shows (boards, running trains, lines,
 * warnings) and over the forecast registry. The assistant service offers them after `TOOLS`; the
 * MCP server does not yet.
 */
export const MAP_TOOLS: readonly ToolDefinition[] = [
  stationBoard,
  runningTrains,
  lines,
  lineProfile,
  warnings,
  outlook,
  disruptionDurations,
];

/** Every tool, the fixed order of a model's tool list. */
export const ALL_TOOLS: readonly ToolDefinition[] = [...TOOLS, ...MAP_TOOLS];
