import { TRAIN_CATEGORIES, TrainCategory } from "@gerlines/schema";
import {
  STATS_DELAY_BINS,
  STATS_LAND_CODES,
  STATS_PATHS,
  StatsLand,
  StatsLandCode,
  StatsLine,
  StatsLineName,
  StatsNetwork,
  type StatsRunGroup,
  StatsStation,
  StatsTrain,
  StatsTrainNumber,
} from "@gerlines/schema/stats";
import { z } from "zod";
import { toolError } from "../errors.ts";
import { capped, percent, tenthMinutes } from "../format.ts";
import type { HandleRegistry } from "../ledger.ts";
import { table } from "../table.ts";
import { name, shortOrNull } from "../text.ts";
import { defineTool, type RunScope, type SourcePart, ToolFailure } from "../tool.ts";
import {
  CATEGORY_TEXT,
  categories,
  count,
  lineHandle,
  minutes,
  operatorHandle,
  percentage,
  placeHandle,
  SOURCES,
  shortName,
  stationHandle,
  thirdPartyName,
  trainHandle,
} from "./common.ts";
import {
  DayRow,
  DaysBlock,
  dayRowOf,
  daysOf,
  Freshness,
  freshnessOf,
  HistogramBin,
  histogramOf,
  OperatorRef,
  operatorRef,
  Period,
  periodInput,
  periodIssues,
  periodQuery,
  ShortSummary,
  STATS_DAYS_SHOWN,
  Summary,
  shortSummaryOf,
  statsSource,
  summaryOf,
} from "./stats-shared.ts";

export const STATS_SCOPES = ["network", "land", "station", "train", "line"] as const;
export const STATS_SECTIONS = [
  "byCategory",
  "byDay",
  "byHour",
  "byLand",
  "byOperator",
  "delayHistogram",
] as const;
export const STATS_GROUPS_SHOWN = 6;
export const STATS_OPERATORS_SHOWN = 10;

const SCOPE_FIELDS = {
  network: [],
  land: ["land", "place"],
  station: ["station"],
  train: ["train", "number", "operator"],
  line: ["line", "lineName", "operator"],
} as const;
/** For each scope, the fields of which exactly one names its subject. */
const SUBJECT = {
  land: ["land", "place"],
  station: ["station"],
  train: ["train", "number"],
  line: ["line", "lineName"],
} as const;
const SCOPED_FIELDS = [
  "land",
  "place",
  "station",
  "train",
  "number",
  "line",
  "lineName",
  "operator",
] as const;

const StatsInput = z
  .strictObject({
    scope: z
      .enum(STATS_SCOPES)
      .describe(
        "network: all of Germany; land: one Land; station: one station; train: one train number; line: one line",
      ),
    land: StatsLandCode.optional().describe("Land code such as DE-BY, for scope land"),
    place: placeHandle
      .optional()
      .describe("For scope land: a P handle, the Land the place lies in"),
    station: stationHandle.optional().describe("For scope station: an S handle"),
    train: trainHandle
      .optional()
      .describe("For scope train: a T handle; its number, category and operator when known"),
    number: StatsTrainNumber.optional().describe(
      "For scope train: a train number as text, such as 705; never read as a handle",
    ),
    line: lineHandle
      .optional()
      .describe("For scope line: an L handle from find, one line of one operator"),
    lineName: StatsLineName.optional().describe(
      "For scope line: a line name as text, such as RE1, S 8 or S1 (the S-Bahn line, never a handle); all operators of that name",
    ),
    operator: operatorHandle
      .optional()
      .describe(
        "An O handle from an earlier stats or segment_profile result, to pick one train or line of several",
      ),
    ...periodInput,
    include: z
      .array(z.enum(STATS_SECTIONS))
      .max(STATS_SECTIONS.length)
      .optional()
      .describe(
        "Breakdowns to add: byCategory, byDay (the last 31 days), byHour, byLand (network), byOperator (station), delayHistogram. byCategory only when left out (none for train and line)",
      ),
  })
  .superRefine((input, context) => {
    const allowed: readonly string[] = SCOPE_FIELDS[input.scope];
    for (const field of SCOPED_FIELDS) {
      if (input[field] !== undefined && !allowed.includes(field)) {
        context.addIssue({
          code: "custom",
          path: [field],
          message: `not used with scope ${input.scope}`,
        });
      }
    }
    const subject: readonly (typeof SCOPED_FIELDS)[number][] =
      input.scope === "network" ? [] : SUBJECT[input.scope];
    const given = subject.filter((field) => input[field] !== undefined);
    if (subject.length > 0 && given.length !== 1) {
      context.addIssue({
        code: "custom",
        path: [subject[0] ?? "scope"],
        message: `scope ${input.scope} needs exactly one of ${subject.join(", ")}`,
      });
    }
    const period = periodIssues(input);
    if (period) context.addIssue({ code: "custom", path: ["from"], message: period });
  });

type Input = z.output<typeof StatsInput>;
type Section = (typeof STATS_SECTIONS)[number];

const CategoryRow = z.strictObject({ category: TrainCategory.nullable(), ...ShortSummary.shape });
const HourRow = z.strictObject({
  hour: z.int().min(0).max(23),
  stops: count,
  cancelled: count,
  observedArrivals: count,
  punctual6Percent: percentage.nullable(),
  meanDelayMinutes: minutes.nullable(),
});
const LandRow = z.strictObject({
  landCode: StatsLandCode,
  name: thirdPartyName,
  ...ShortSummary.shape,
});
const OperatorRow = z.strictObject({ operator: OperatorRef.nullable(), ...ShortSummary.shape });

const Group = z.strictObject({
  operator: OperatorRef.nullable(),
  category: TrainCategory.nullable(),
  line: shortName.nullable(),
  runs: count,
  summary: Summary,
});

const GroupDayRow = z.strictObject({
  group: z
    .int()
    .min(0)
    .max(STATS_GROUPS_SHOWN - 1)
    .describe("Index of the group in groups.table"),
  ...DayRow.shape,
  runs: count,
});

/** Day rows of the groups together: the newest STATS_DAYS_SHOWN of all, each naming its group. */
const GroupDays = z.strictObject({
  total: count.describe("Day rows of the shown groups in all"),
  shownFrom: DaysBlock.shape.shownFrom,
  table: table(GroupDayRow, STATS_DAYS_SHOWN),
});

const StatsData = z.strictObject({
  scope: z.enum(STATS_SCOPES),
  period: Period,
  categories: categories.nullable().describe("Categories counted; null is all"),
  subject: z.strictObject({
    land: z.strictObject({ code: StatsLandCode, name: thirdPartyName }).optional(),
    station: z
      .strictObject({
        station: stationHandle,
        name: thirdPartyName,
        landCode: z
          .string()
          .max(6)
          .regex(/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/)
          .nullable(),
      })
      .optional(),
    number: z
      .string()
      .max(12)
      .regex(/^[0-9A-Za-z]{1,12}$/)
      .optional(),
    line: shortName.optional(),
    operator: operatorHandle.nullable().optional(),
  }),
  summary: Summary.nullable().describe("All trains in scope; null for train and line, see groups"),
  departures: z
    .strictObject({ observed: count, punctual6Percent: percentage.nullable() })
    .optional()
    .describe("Departures from the station, less than 6 minutes late"),
  outsideGermany: z.strictObject({ foreignStops: count, unassignedStops: count }).optional(),
  groups: z
    .strictObject({ total: count, table: table(Group, STATS_GROUPS_SHOWN) })
    .optional()
    .describe("One row per operator, category and line behind the number or line name"),
  groupDays: GroupDays.optional().describe(
    `For train and line with byDay: day rows of all shown groups together, the newest ${STATS_DAYS_SHOWN}`,
  ),
  included: z.array(z.enum(STATS_SECTIONS)).max(STATS_SECTIONS.length),
  byCategory: table(CategoryRow, TRAIN_CATEGORIES.length + 1).optional(),
  byDay: DaysBlock.optional(),
  byHour: table(HourRow, 24).optional(),
  byLand: table(LandRow, STATS_LAND_CODES.length).optional(),
  byOperator: z
    .strictObject({ total: count, table: table(OperatorRow, STATS_OPERATORS_SHOWN) })
    .optional(),
  delayHistogram: table(HistogramBin, STATS_DELAY_BINS.length)
    .optional()
    .describe("Arrivals per delay bin; for train and line, of the first group only"),
  freshness: Freshness,
});

type Data = z.infer<typeof StatsData>;
type Breakdown = z.infer<typeof StatsNetwork>;

function sectionsOf(input: Input): Section[] {
  const wanted =
    input.include ?? (input.scope === "train" || input.scope === "line" ? [] : ["byCategory"]);
  const possible: Record<Section, boolean> = {
    byCategory: input.scope !== "train" && input.scope !== "line",
    byDay: true,
    byHour: input.scope !== "train" && input.scope !== "line",
    byLand: input.scope === "network",
    byOperator: input.scope === "station",
    delayHistogram: true,
  };
  return STATS_SECTIONS.filter((section) => wanted.includes(section) && possible[section]);
}

function breakdownOf(
  answer: Pick<Breakdown, "byCategory" | "byDay" | "byHour" | "delayHistogram">,
  sections: Section[],
): Partial<Data> {
  const has = (section: Section) => sections.includes(section);
  return {
    ...(has("byCategory")
      ? {
          byCategory: answer.byCategory.map((row) => ({
            category: row.category,
            ...shortSummaryOf(row.summary),
          })),
        }
      : {}),
    ...(has("byDay") ? { byDay: daysOf(answer.byDay) } : {}),
    ...(has("byHour")
      ? {
          byHour: answer.byHour.map((hour) => ({
            hour: hour.hour,
            stops: hour.stops,
            cancelled: hour.cancelled,
            observedArrivals: hour.observedArrivals,
            punctual6Percent: percent(hour.punctual6),
            meanDelayMinutes: tenthMinutes(hour.meanDelayS),
          })),
        }
      : {}),
    ...(has("delayHistogram") ? { delayHistogram: histogramOf(answer.delayHistogram) } : {}),
  };
}

function groupsOf(
  groups: readonly StatsRunGroup[],
  ledger: HandleRegistry,
): NonNullable<Data["groups"]> {
  const shown = capped(groups, STATS_GROUPS_SHOWN);
  return {
    total: shown.total,
    table: shown.items.map((group) => ({
      operator: operatorRef(group.operator, ledger),
      category: group.category,
      line: shortOrNull(group.line),
      runs: group.runs,
      summary: summaryOf(group.summary),
    })),
  };
}

/** The day rows of the shown groups together, the newest first chosen, oldest first shown. */
function groupDaysOf(groups: readonly StatsRunGroup[]): z.infer<typeof GroupDays> {
  const all = groups
    .slice(0, STATS_GROUPS_SHOWN)
    .flatMap((group, index) =>
      group.byDay.map((day) => ({ group: index, ...dayRowOf(day), runs: day.runs })),
    );
  const newest = [...all]
    .sort((a, b) => (a.day === b.day ? a.group - b.group : a.day < b.day ? 1 : -1))
    .slice(0, STATS_DAYS_SHOWN)
    .sort((a, b) => (a.day === b.day ? a.group - b.group : a.day < b.day ? -1 : 1));
  return { total: all.length, shownFrom: newest[0]?.day ?? null, table: newest };
}

function common(
  input: Input,
  answer: { period: Data["period"]; freshness: Parameters<typeof freshnessOf>[0] },
  sections: Section[],
  categories: readonly TrainCategory[] | null,
) {
  return {
    scope: input.scope,
    period: answer.period,
    categories: categories === null ? null : [...categories],
    included: sections,
    freshness: freshnessOf(answer.freshness),
  };
}

type Read = (
  input: Input,
  scope: RunScope,
  sections: Section[],
) => Promise<{ data: Data; source: SourcePart }>;

const readNetwork: Read = async (input, scope, sections) => {
  const today = input.from === undefined && input.to === undefined;
  const path = today ? STATS_PATHS.today : STATS_PATHS.period;
  const answer = await scope.read(StatsNetwork, path, path, periodQuery(input));
  const byLand = sections.includes("byLand")
    ? {
        byLand: answer.byLand.map((land) => ({
          landCode: land.landCode,
          name: name(land.name),
          ...shortSummaryOf(land.summary),
        })),
      }
    : {};
  return {
    data: {
      ...common(input, answer, sections, answer.categories),
      subject: {},
      summary: summaryOf(answer.summary),
      outsideGermany: answer.outsideGermany,
      ...breakdownOf(answer, sections),
      ...byLand,
    },
    source: statsSource(answer.freshness, answer.sources),
  };
};

function refused(path: string, message: string): ToolFailure {
  return new ToolFailure(toolError("invalid_input", { issues: [{ path, message }] }));
}

function landOf(input: Input, scope: RunScope): string {
  if (input.land) return input.land;
  const place = scope.resolve(input.place ?? "", "place", "place");
  if (place.landCode === null) {
    throw refused("place", `${place.handle} lies in no Land the statistics cover`);
  }
  return place.landCode;
}

interface RunSubject {
  readonly path: string;
  readonly template: string;
  readonly operatorId: string | null;
  readonly categories: TrainCategory[] | undefined;
}

function trainSubject(input: Input, scope: RunScope, chosen: string | null): RunSubject {
  const train = input.train ? scope.resolve(input.train, "train", "train") : null;
  const number = train ? (train.number ?? null) : (input.number ?? null);
  if (number === null) {
    throw refused("train", `the number of ${input.train} is not known; read it with train_status`);
  }
  return {
    path: `/api/v1/stats/trains/${encodeURIComponent(number)}`,
    template: STATS_PATHS.train,
    operatorId: chosen ?? train?.operatorId ?? null,
    categories: input.categories ?? (train?.category ? [train.category] : undefined),
  };
}

function lineSubject(input: Input, scope: RunScope, chosen: string | null): RunSubject {
  const line = input.line ? scope.resolve(input.line, "line", "line") : null;
  return {
    path: `/api/v1/stats/lines/${encodeURIComponent(line?.line ?? input.lineName ?? "")}`,
    template: STATS_PATHS.line,
    operatorId: chosen ?? line?.operatorId ?? null,
    categories: input.categories ?? (line ? [line.category] : undefined),
  };
}

/** The route, operator and categories a train or line question resolves to. */
function runSubject(input: Input, scope: RunScope): RunSubject {
  const chosen = input.operator ? scope.resolve(input.operator, "operator", "operator").id : null;
  return input.scope === "train"
    ? trainSubject(input, scope, chosen)
    : lineSubject(input, scope, chosen);
}

const readLand: Read = async (input, scope, sections) => {
  const path = `/api/v1/stats/lands/${encodeURIComponent(landOf(input, scope))}`;
  const answer = await scope.read(StatsLand, STATS_PATHS.land, path, periodQuery(input));
  return {
    data: {
      ...common(input, answer, sections, answer.categories),
      subject: { land: { code: answer.land.code, name: name(answer.land.name) } },
      summary: summaryOf(answer.summary),
      ...breakdownOf(answer, sections),
    },
    source: statsSource(answer.freshness, answer.sources),
  };
};

const readStationStats: Read = async (input, scope, sections) => {
  const entry = scope.resolve(input.station ?? "", "station", "station");
  const path = `/api/v1/stats/stations/${encodeURIComponent(entry.id)}`;
  const answer = await scope.read(StatsStation, STATS_PATHS.station, path, periodQuery(input));
  const operators = capped(answer.byOperator, STATS_OPERATORS_SHOWN);
  const byOperator = sections.includes("byOperator")
    ? {
        byOperator: {
          total: operators.total,
          table: operators.items.map((row) => ({
            operator: operatorRef(row.operator, scope.ledger),
            ...shortSummaryOf(row.summary),
          })),
        },
      }
    : {};
  const stationName = name(answer.station.name);
  return {
    data: {
      ...common(input, answer, sections, answer.categories),
      subject: {
        station: {
          station: scope.ledger.register({
            kind: "station",
            id: answer.station.id,
            label: stationName,
          }),
          name: stationName,
          landCode: answer.station.landCode,
        },
      },
      summary: summaryOf(answer.summary),
      departures: {
        observed: answer.departures.observed,
        punctual6Percent: percent(answer.departures.punctual6),
      },
      ...breakdownOf(answer, sections),
      ...byOperator,
    },
    source: statsSource(answer.freshness, answer.sources),
  };
};

const readRuns: Read = async (input, scope, sections) => {
  const subject = runSubject(input, scope);
  const query = periodQuery({ ...input, categories: subject.categories });
  if (subject.operatorId) query.set("operator", subject.operatorId);
  const answer =
    input.scope === "train"
      ? await scope.read(StatsTrain, subject.template, subject.path, query)
      : await scope.read(StatsLine, subject.template, subject.path, query);
  const operator =
    subject.operatorId === null
      ? null
      : scope.ledger.register({
          kind: "operator",
          id: subject.operatorId,
          label: subject.operatorId,
        });
  return {
    data: {
      ...common(input, answer, sections, subject.categories ?? null),
      subject: {
        ...("number" in answer
          ? { number: answer.number }
          : { line: shortOrNull(answer.line) ?? name(answer.line) }),
        operator,
      },
      summary: null,
      groups: groupsOf(answer.groups, scope.ledger),
      ...(sections.includes("byDay") ? { groupDays: groupDaysOf(answer.groups) } : {}),
      ...(sections.includes("delayHistogram") && answer.groups[0]
        ? { delayHistogram: histogramOf(answer.groups[0].delayHistogram) }
        : {}),
    },
    source: statsSource(answer.freshness, answer.sources),
  };
};

const READERS: Record<Input["scope"], Read> = {
  network: readNetwork,
  land: readLand,
  station: readStationStats,
  train: readRuns,
  line: readRuns,
};

export const stats = defineTool({
  name: "stats",
  description: [
    "Punctuality, cancellations and delays from GerLines' own recorded history: for the network, a Land, a station, a train number or a line, for one Berlin service day or a period of up to 366 days (today when no dates are given).",
    "punctual6Percent is DB's rule: arrivals less than 6 minutes late among observed arrivals, cancellations not counted; percentages to one decimal, minutes to one decimal.",
    "Statistics trail the live map by up to about 40 minutes (freshness). A null figure means nothing was observed: say there is no data, never 0.",
    "A train number or line name can stand for several trains: groups lists them with operator handles (O1); pass one as operator to narrow. No route gives a line at one station.",
    "Days backfilled from archives have no line and no operator, so a line or operator question for such days has no answer.",
    "Ask for breakdowns only when needed (include); lists are capped and state their total.",
    "Handles it takes: station an S handle; train a T handle; line an L handle from find (one line of one operator); place a P handle (the Land it lies in); operator an O handle from an earlier stats or segment_profile result. A handle of another kind is refused as wrong_handle_kind.",
    "Text it takes: land a Land code, number a train number, lineName a line name. A text field is never read as a handle: lineName S1 is the S-Bahn line S1, the station handle S1 goes only into station.",
    CATEGORY_TEXT,
  ].join(" "),
  input: StatsInput,
  data: StatsData,
  budget: { typicalChars: 3_300, worstChars: 6_300, ceilingChars: 61_418 },
  sources: SOURCES.statistics,
  async run(input, scope) {
    return READERS[input.scope](input, scope, sectionsOf(input));
  },
});
