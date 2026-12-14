import { ROUTER_HEALTH_PATH } from "@gerlines/schema/journeys";
import { DataSourceKind, DataSourceState, DataStatus, STATUS_PATH } from "@gerlines/schema/status";
import { z } from "zod";
import { berlinTime, berlinTimeOrNull } from "../format.ts";
import { LICENCE_ID } from "../result.ts";
import { table } from "../table.ts";
import { name } from "../text.ts";
import { defineTool } from "../tool.ts";
import { berlinInstant, count, SOURCES, thirdPartyName } from "./common.ts";

const RouterHealth = z.object({ status: z.literal("ok"), latencyMs: z.number().nonnegative() });

export const STATUS_SOURCES_SHOWN = 16;
const STATE_ORDER: Record<DataSourceStateName, number> = {
  down: 0,
  stale: 1,
  not_recorded: 2,
  ok: 3,
};

type DataSourceStateName = z.infer<typeof DataSourceState>;

const StatusData = z.strictObject({
  checkedAt: berlinInstant,
  live: z.strictObject({
    state: DataSourceState,
    confirmedAt: berlinInstant.nullable().describe("The live engine's last confirmed tick"),
    frameAgeSeconds: count.nullable(),
    staleAfterSeconds: count,
  }),
  sources: table(
    z.strictObject({
      name: thirdPartyName,
      kind: DataSourceKind,
      country: z
        .string()
        .max(2)
        .regex(/^[A-Z]{2}$/),
      state: DataSourceState,
      recordedAt: berlinInstant.nullable().describe("Newest payload the recorder stored"),
      onMapAt: berlinInstant.nullable().describe("Newest payload the live map has folded in"),
      staleAfterSeconds: count.nullable(),
      licence: z
        .string()
        .max(120)
        .regex(LICENCE_ID)
        .nullable()
        .describe("The feed's licence as the source table names it; null when not known"),
    }),
    STATUS_SOURCES_SHOWN,
    `Sources with a problem first; at most ${STATUS_SOURCES_SHOWN}`,
  ),
  sourcesTotal: count,
  router: z.strictObject({
    state: z.enum(["ok", "unavailable", "not_configured", "unknown"]),
    latencyMs: z.int().min(0).max(600_000).nullable().describe("Whole milliseconds"),
  }),
});

export const dataStatus = defineTool({
  name: "data_status",
  description: [
    "How fresh GerLines' data is right now: the live engine's last tick, each source of the map (timetable, realtime feeds, DB IRIS, neighbouring countries) with its state and the time of its newest payload, and whether the journey planner answers.",
    "States: ok fresh; stale older than its threshold; down nothing new for an hour or not fetched; not_recorded no reading held.",
    "Use it to explain missing or old live data and before answering live questions when another tool said unavailable. When live is down, answer from the timetable with a plain label.",
    "Each source names its licence. The times are GerLines' own readings of the feeds, so the result names no source of its own.",
    "Takes no input and no handle.",
  ].join(" "),
  input: z.strictObject({}),
  data: StatusData,
  budget: { typicalChars: 1_700, worstChars: 1_700, ceilingChars: 6_973 },
  sources: SOURCES.dataStatus,
  async run(_input, scope) {
    const status = await scope.read(DataStatus, STATUS_PATH, STATUS_PATH);
    const health = await scope.get(ROUTER_HEALTH_PATH, ROUTER_HEALTH_PATH);
    const healthy = health.ok ? RouterHealth.safeParse(health.body) : null;
    const router: z.infer<typeof StatusData>["router"] = healthy?.success
      ? { state: "ok", latencyMs: Math.min(Math.round(healthy.data.latencyMs), 600_000) }
      : {
          state:
            !health.ok && health.error.code === "not_configured"
              ? "not_configured"
              : !health.ok && health.error.code === "unavailable"
                ? "unavailable"
                : "unknown",
          latencyMs: null,
        };
    return {
      data: {
        checkedAt: berlinTime(status.at),
        live: {
          state: status.live.state,
          confirmedAt: berlinTimeOrNull(status.live.confirmedAt),
          frameAgeSeconds: status.live.frameAgeSeconds,
          staleAfterSeconds: status.live.staleAfterSeconds,
        },
        sources: [...status.sources]
          .sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state])
          .slice(0, STATUS_SOURCES_SHOWN)
          .map((source) => ({
            name: name(source.name),
            kind: source.kind,
            country: source.country,
            state: source.state,
            recordedAt: berlinTimeOrNull(source.recordedAt),
            onMapAt: berlinTimeOrNull(source.dataTime),
            staleAfterSeconds: source.staleAfterSeconds,
            licence:
              source.licence && LICENCE_ID.test(source.licence.id) ? source.licence.id : null,
          })),
        sourcesTotal: status.sources.length,
        router,
      },
      source: {
        dataTime: berlinTime(status.at),
        dataTimeKind: "status_checked" as const,
        sourcesInAnswer: status.sources.every((source) => source.licence !== undefined),
        sources: [],
      },
    };
  },
});
