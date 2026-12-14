import { TrainCategory } from "@gerlines/schema";
import { z } from "zod";
import { berlinTime, berlinTimeOrNull, tenthMinutes, wholeMinutes } from "../format.ts";
import { table } from "../table.ts";
import { dataText, name, nameOrNull, shortOrNull } from "../text.ts";
import { defineTool, type RunScope } from "../tool.ts";
import {
  berlinInstant,
  CATEGORY_TEXT,
  category,
  count,
  lineHandle,
  minutes,
  operatorIdOf,
  percentage,
  routeTrainNumber,
  serviceDay,
  shortName,
  stationHandle,
  TIME_TEXT,
  tenths,
  thirdPartyName,
  trainHandle,
  wholeMinutesSchema,
} from "./common.ts";
import {
  atQuery,
  code,
  MAP_SOURCES,
  oneDecimal,
  RouteSource,
  routeSources,
  sharePercent,
} from "./map-shared.ts";

const AT_TEXT =
  "It reads at the instant the viewer's map shows, which the result repeats as at; that instant is now for this answer.";

const Stop = z.looseObject({ stopPlaceId: z.string(), name: z.string() });

const RouteTrain = z.looseObject({
  tripInstanceId: z.uuid(),
  title: z.string(),
  trainNumber: z.string().nullable().optional(),
  category: TrainCategory,
  operator: z.looseObject({ id: z.string(), name: z.string() }).nullable().optional(),
});

function trainOf(scope: RunScope, train: z.infer<typeof RouteTrain>): string {
  return scope.ledger.register({
    kind: "train",
    id: train.tripInstanceId,
    label: name(train.title),
    number: routeTrainNumber(train.trainNumber),
    category: train.category,
    operatorId: operatorIdOf(train.operator?.id),
    operatorName: train.operator ? dataText(train.operator.name, 120) : null,
  });
}

const BOARD_ROWS = 15;

const BoardAnswer = z.looseObject({
  station: z.looseObject({ name: z.string() }),
  direction: z.enum(["departures", "arrivals"]),
  at: z.string(),
  window: z.looseObject({ minutes: z.number() }),
  total: z.number(),
  rows: z.array(
    z.looseObject({
      train: RouteTrain,
      scheduledTime: z.string(),
      predictedTime: z.string().nullable(),
      timeKind: z.string(),
      delaySeconds: z.number().nullable(),
      platform: z.looseObject({
        scheduled: z.string().nullable(),
        actual: z.string().nullable(),
        changed: z.boolean().nullable(),
      }),
      state: z.string(),
      end: Stop.nullable(),
    }),
  ),
  realtime: z.looseObject({ state: z.string(), knownAt: z.string().nullable() }),
  sources: z.array(RouteSource).optional(),
});

export const stationBoard = defineTool({
  name: "station_board",
  description: [
    "The departure or arrival board of one station: the trains of the next minutes with the scheduled time, the time now expected, the delay, the platform and where each train runs to (departures) or ends (arrivals).",
    "Use it for what leaves or arrives at a station now or soon, and to find a delayed train at a station. Each row gives a T handle for train_status.",
    AT_TEXT,
    "state says whether a call is scheduled, cancelled or added; timeKind says whether the expected time happened, is predicted by the feed, or is carried on from an earlier stop. A null delay means no realtime for that train: say it is not known.",
    TIME_TEXT,
  ].join(" "),
  input: z.strictObject({
    station: stationHandle.describe("Station handle such as S1"),
    direction: z.enum(["departures", "arrivals"]).optional().describe("Default departures"),
    minutes: z.int().min(10).max(180).optional().describe("How far ahead, default 60"),
    limit: z.int().min(1).max(BOARD_ROWS).optional().describe("Rows, default 10"),
  }),
  data: z.strictObject({
    station: z.strictObject({ station: stationHandle, name: thirdPartyName }),
    direction: z.enum(["departures", "arrivals"]),
    at: berlinInstant,
    windowMinutes: wholeMinutesSchema,
    total: count.describe("Calls in the window; rows holds the first of them"),
    realtime: code.describe("current, stale or none: whether the feed's times are fresh"),
    rows: table(
      z.strictObject({
        train: trainHandle,
        title: shortName,
        category,
        towards: thirdPartyName.nullable(),
        scheduled: berlinInstant,
        expected: berlinInstant.nullable(),
        delayMinutes: wholeMinutesSchema.nullable(),
        platform: shortName.nullable(),
        platformChanged: z.boolean().nullable(),
        state: code,
        timeKind: code,
      }),
      BOARD_ROWS,
    ),
  }),
  budget: { typicalChars: 2_400, worstChars: 3_800, ceilingChars: 9_000 },
  sources: MAP_SOURCES,
  async run(input, scope) {
    const entry = scope.resolve(input.station, "station", "station");
    const answer = await scope.read(
      BoardAnswer,
      "/api/v1/stations/{id}/board",
      `/api/v1/stations/${encodeURIComponent(entry.id)}/board`,
      atQuery(scope, {
        direction: input.direction,
        minutes: input.minutes === undefined ? undefined : String(input.minutes),
        limit: String(input.limit ?? 10),
      }),
    );
    return {
      data: {
        station: { station: input.station, name: name(answer.station.name) },
        direction: answer.direction,
        at: berlinTime(answer.at),
        windowMinutes: Math.round(answer.window.minutes),
        total: answer.total,
        realtime: code.parse(answer.realtime.state),
        rows: answer.rows.slice(0, BOARD_ROWS).map((row) => ({
          train: trainOf(scope, row.train),
          title: shortOrNull(row.train.title) ?? name(row.train.title),
          category: row.train.category,
          towards: nameOrNull(row.end?.name),
          scheduled: berlinTime(row.scheduledTime),
          expected: berlinTimeOrNull(row.predictedTime),
          delayMinutes: wholeMinutes(row.delaySeconds),
          platform: shortOrNull(row.platform.actual ?? row.platform.scheduled),
          platformChanged: row.platform.changed,
          state: code.parse(row.state),
          timeKind: code.parse(row.timeKind),
        })),
      },
      source: {
        dataTime: berlinTimeOrNull(answer.realtime.knownAt),
        dataTimeKind:
          answer.realtime.knownAt === null ? ("none" as const) : ("feed_observed" as const),
        ...routeSources(answer.sources),
      },
    };
  },
});

const RUNNING_ROWS = 12;

const RunningAnswer = z.looseObject({
  at: z.string(),
  total: z.number(),
  trains: z.array(
    z.looseObject({
      train: RouteTrain,
      origin: Stop,
      destination: Stop,
      delaySeconds: z.number().nullable(),
      next: z.looseObject({ name: z.string(), arrival: z.string().nullable() }).nullable(),
    }),
  ),
  sources: z.array(RouteSource).optional(),
});

export const runningTrains = defineTool({
  name: "running_trains",
  description: [
    "The trains that are running now, most delayed first or by departure: each with its delay, where it comes from and goes to, and its next stop.",
    "Use it for which trains are most delayed now, how many trains run now, or to find a running train of a category or by a text such as ICE or a line name. Each row gives a T handle for train_status.",
    AT_TEXT,
    "total counts every running train that matches. A null delay means no realtime for that train.",
    CATEGORY_TEXT,
    TIME_TEXT,
  ].join(" "),
  input: z.strictObject({
    query: z.string().min(1).max(60).optional().describe("Text of the title, such as ICE or RE1"),
    category: category.optional(),
    sort: z.enum(["delay", "departure"]).optional().describe("Default delay, most delayed first"),
    limit: z.int().min(1).max(RUNNING_ROWS).optional().describe("Rows, default 8"),
  }),
  data: z.strictObject({
    at: berlinInstant,
    total: count,
    trains: table(
      z.strictObject({
        train: trainHandle,
        title: shortName,
        category,
        operator: thirdPartyName.nullable(),
        from: thirdPartyName,
        to: thirdPartyName,
        delayMinutes: wholeMinutesSchema.nullable(),
        nextStop: thirdPartyName.nullable(),
        nextArrival: berlinInstant.nullable(),
      }),
      RUNNING_ROWS,
    ),
  }),
  budget: { typicalChars: 3_200, worstChars: 5_000, ceilingChars: 9_000 },
  sources: MAP_SOURCES,
  async run(input, scope) {
    const answer = await scope.read(
      RunningAnswer,
      "/api/v1/trains/running",
      "/api/v1/trains/running",
      atQuery(scope, {
        q: input.query,
        category: input.category,
        sort: input.sort ?? "delay",
        limit: String(input.limit ?? 8),
      }),
    );
    return {
      data: {
        at: berlinTime(answer.at),
        total: answer.total,
        trains: answer.trains.slice(0, RUNNING_ROWS).map((row) => ({
          train: trainOf(scope, row.train),
          title: shortOrNull(row.train.title) ?? name(row.train.title),
          category: row.train.category,
          operator: nameOrNull(row.train.operator?.name),
          from: name(row.origin.name),
          to: name(row.destination.name),
          delayMinutes: wholeMinutes(row.delaySeconds),
          nextStop: nameOrNull(row.next?.name),
          nextArrival: berlinTimeOrNull(row.next?.arrival),
        })),
      },
      source: { dataTime: null, dataTimeKind: "none" as const, ...routeSources(answer.sources) },
    };
  },
});

const LINE_ROWS = 10;

const RouteLine = z.looseObject({
  id: z.string().min(1).max(160),
  name: z.string(),
  rawName: z.string(),
  category: TrainCategory,
  operators: z.array(z.looseObject({ id: z.string(), name: z.string() })),
  termini: z.array(Stop),
  stops: z.number(),
  lengthKm: z.number().nullable(),
  tripsToday: z.number(),
});

const LinesAnswer = z.looseObject({
  at: z.string(),
  total: z.number(),
  lines: z.array(RouteLine),
  sources: z.array(RouteSource).optional(),
});

export const lines = defineTool({
  name: "lines",
  description: [
    "The lines of today's timetable: each with its name, kind, operator, its two ends, how many stops and trains it has and its length.",
    "Use it to find a line by its name (RE1 exists in several regions: every one is a row of its own), to list the lines of a Land, and to get the L handle that line_profile and stats take.",
    AT_TEXT,
    CATEGORY_TEXT,
  ].join(" "),
  input: z.strictObject({
    query: z.string().min(1).max(60).optional().describe("Line name such as RE1 or S 1"),
    category: category.optional(),
    land: z
      .string()
      .regex(/^DE-[A-Z]{2}$/)
      .optional()
      .describe("Land code such as DE-NW"),
    limit: z.int().min(1).max(LINE_ROWS).optional().describe("Rows, default 6"),
  }),
  data: z.strictObject({
    at: berlinInstant,
    total: count,
    lines: table(
      z.strictObject({
        line: lineHandle,
        name: shortName,
        category,
        operator: thirdPartyName.nullable(),
        from: thirdPartyName.nullable(),
        to: thirdPartyName.nullable(),
        stops: count,
        trainsToday: count,
        lengthMetres: count.nullable(),
      }),
      LINE_ROWS,
    ),
  }),
  budget: { typicalChars: 1_500, worstChars: 2_300, ceilingChars: 7_000 },
  sources: MAP_SOURCES,
  async run(input, scope) {
    const answer = await scope.read(
      LinesAnswer,
      "/api/v1/lines",
      "/api/v1/lines",
      atQuery(scope, {
        q: input.query,
        category: input.category,
        land: input.land,
        limit: String(input.limit ?? 6),
      }),
    );
    return {
      data: {
        at: berlinTime(answer.at),
        total: answer.total,
        lines: answer.lines.slice(0, LINE_ROWS).map((line) => ({
          line: scope.ledger.register({
            kind: "line",
            id: line.id,
            label: name(`${line.name} ${line.operators[0]?.name ?? ""}`.trim()),
            line: dataText(line.rawName, 80),
            category: line.category,
            operatorId: operatorIdOf(line.operators[0]?.id),
          }),
          name: shortOrNull(line.name) ?? name(line.name),
          category: line.category,
          operator: nameOrNull(line.operators[0]?.name),
          from: nameOrNull(line.termini[0]?.name),
          to: nameOrNull(line.termini[1]?.name),
          stops: line.stops,
          trainsToday: line.tripsToday,
          lengthMetres: line.lengthKm === null ? null : Math.round(line.lengthKm * 1000),
        })),
      },
      source: { dataTime: null, dataTimeKind: "none" as const, ...routeSources(answer.sources) },
    };
  },
});

const SECTION_ROWS = 40;

const ProfileAnswer = z.looseObject({
  name: z.string(),
  at: z.string(),
  days: z.looseObject({ from: z.string(), to: z.string(), observed: z.number() }),
  minRuns: z.number(),
  directions: z.array(
    z.looseObject({
      from: Stop,
      to: Stop,
      sections: z.array(
        z.looseObject({
          from: Stop,
          to: Stop,
          status: z.string(),
          runs: z.number(),
          medianChangeS: z.number().nullable(),
          p90ChangeS: z.number().nullable(),
          losingShare: z.number().nullable(),
          gainingShare: z.number().nullable().optional(),
          meanChangeS: z.number().nullable().optional(),
          medianDelayS: z.number().nullable(),
          speed: z.looseObject({
            scheduledKmh: z.number().nullable(),
            observedKmh: z.number().nullable(),
          }),
        }),
      ),
    }),
  ),
  sources: z.array(RouteSource).optional(),
});

const Section = z.strictObject({
  from: thirdPartyName,
  to: thirdPartyName,
  status: code.describe("known, or too_few_runs when the days hold too few runs to say anything"),
  runs: count,
  medianChangeMinutes: minutes
    .nullable()
    .describe("Delay gained (plus) or made up (minus) on this section, the median run"),
  worstRunsChangeMinutes: minutes.nullable().describe("The same for the runs that lost most"),
  losingPercent: percentage
    .nullable()
    .describe("Share of the runs that lost a minute or more here"),
  gainingPercent: percentage
    .nullable()
    .describe("Share of the runs that made up more than a minute here"),
  meanChangeMinutes: minutes
    .nullable()
    .describe("Average delay gained (plus) or made up (minus) on this section over all runs"),
  medianDelayMinutes: minutes.nullable().describe("Delay at the end of the section"),
  scheduledKmh: tenths(z.number().min(0).max(999)).nullable(),
  observedKmh: tenths(z.number().min(0).max(999)).nullable(),
});

export const lineProfile = defineTool({
  name: "line_profile",
  description: [
    "Where one line loses time: for each direction, section by section between two stops, how much delay the runs of the last days gained or made up there, how many runs lost time, the delay at the section's end and the speeds.",
    "Use it for the weak section of a line. Takes an L handle from lines. A section with the status too_few_runs has nulls: leave it out or say there were too few runs.",
    AT_TEXT,
    "period and days say which days the runs come from, minRuns how many runs a section needs. A speed by reference shows its unit already.",
  ].join(" "),
  input: z.strictObject({
    line: lineHandle.describe("Line handle such as L1, from lines"),
    days: z.int().min(1).max(28).optional().describe("Days to look back, default 7"),
  }),
  data: z.strictObject({
    name: shortName,
    at: berlinInstant,
    period: z.strictObject({ from: serviceDay, to: serviceDay }),
    days: count.describe("Days of the period that hold observed runs"),
    minRuns: count,
    directions: z
      .array(
        z.strictObject({
          from: thirdPartyName,
          to: thirdPartyName,
          sections: table(Section, SECTION_ROWS),
        }),
      )
      .max(2),
  }),
  budget: { typicalChars: 4_200, worstChars: 7_500, ceilingChars: 16_000 },
  sources: MAP_SOURCES,
  async run(input, scope) {
    const entry = scope.resolve(input.line, "line", "line");
    const answer = await scope.read(
      ProfileAnswer,
      "/api/v1/lines/{id}/profile",
      `/api/v1/lines/${encodeURIComponent(entry.id)}/profile`,
      atQuery(scope, { days: input.days === undefined ? undefined : String(input.days) }),
    );
    return {
      data: {
        name: shortOrNull(answer.name) ?? name(answer.name),
        at: berlinTime(answer.at),
        period: { from: answer.days.from, to: answer.days.to },
        days: answer.days.observed,
        minRuns: answer.minRuns,
        directions: answer.directions.slice(0, 2).map((direction) => ({
          from: name(direction.from.name),
          to: name(direction.to.name),
          sections: direction.sections.slice(0, SECTION_ROWS).map((section) => ({
            from: name(section.from.name),
            to: name(section.to.name),
            status: code.parse(section.status),
            runs: section.runs,
            medianChangeMinutes: tenthMinutes(section.medianChangeS),
            worstRunsChangeMinutes: tenthMinutes(section.p90ChangeS),
            losingPercent: sharePercent(section.losingShare),
            gainingPercent: sharePercent(section.gainingShare ?? null),
            meanChangeMinutes: tenthMinutes(section.meanChangeS ?? null),
            medianDelayMinutes: tenthMinutes(section.medianDelayS),
            scheduledKmh: oneDecimal(section.speed.scheduledKmh),
            observedKmh: oneDecimal(section.speed.observedKmh),
          })),
        })),
      },
      source: { dataTime: null, dataTimeKind: "none" as const, ...routeSources(answer.sources) },
    };
  },
});
