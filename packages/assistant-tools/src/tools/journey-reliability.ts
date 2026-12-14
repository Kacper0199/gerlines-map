import { TrainCategory } from "@gerlines/schema";
import {
  JOURNEY_RELIABILITY_PATH,
  JourneyReliabilityResponse,
  RELIABILITY_MISSING_REASONS,
  type TrainReliability,
} from "@gerlines/schema/journeys";
import { z } from "zod";
import { toolError } from "../errors.ts";
import { berlinTimeOrNull, percent } from "../format.ts";
import { type LedgerTrain, RELIABILITY_OPERATOR, UNCHECKED_REASONS } from "../ledger.ts";
import { table } from "../table.ts";
import { nameOrNull, shortOrNull } from "../text.ts";
import { defineTool, type RunScope, ToolFailure } from "../tool.ts";
import {
  blockSources,
  count,
  journeyHandle,
  percentage,
  SOURCES,
  serviceDay,
  shortName,
  thirdPartyName,
  trainHandle,
} from "./common.ts";
import { TRAIN_LEGS_MAX } from "./journeys.ts";

export const RELIABILITY_TRAINS_MAX = 10;

const TrainKey = z.strictObject({
  category: TrainCategory,
  number: z
    .string()
    .regex(/^[0-9A-Za-z]{1,12}$/)
    .describe("Train number such as 705"),
  operator: z
    .string()
    .regex(RELIABILITY_OPERATOR)
    .optional()
    .describe("Operator name, when several operators run this number"),
});

const ReliabilityInput = z
  .strictObject({
    journey: journeyHandle.optional().describe("A journey handle (J1): every train of it"),
    trains: z
      .array(
        z.union([
          z.strictObject({ train: trainHandle.describe("A T handle of a train run") }),
          TrainKey,
        ]),
      )
      .min(1)
      .max(RELIABILITY_TRAINS_MAX)
      .optional()
      .describe("Trains to check: each a T handle, or a category and a number as text"),
  })
  .refine((input) => (input.journey === undefined) !== (input.trains === undefined), {
    message: "give either journey or trains",
    path: ["journey"],
  });

const key = {
  category: TrainCategory,
  number: shortName.nullable(),
  line: shortName.nullable(),
  operator: thirdPartyName.nullable(),
};

const Row = z.union([
  z.strictObject({
    status: z.literal("known"),
    ...key,
    punctual6Percent: percentage.describe("Observed arrivals less than 6 minutes late"),
    observedArrivals: count,
    runs: count,
    firstDay: serviceDay.nullable(),
  }),
  z.strictObject({
    status: z.literal("missing"),
    ...key,
    reason: z.enum(RELIABILITY_MISSING_REASONS),
  }),
  z.strictObject({
    status: z.literal("not_checked"),
    ...key,
    reason: z
      .enum(UNCHECKED_REASONS)
      .describe(
        "no_number: the train has no number; unusable_number: not a number the route takes",
      ),
  }),
]);

const ReliabilityData = z.strictObject({
  period: z
    .strictObject({ from: serviceDay, to: serviceDay, days: count })
    .nullable()
    .describe("Null when no train could be looked up"),
  trains: table(Row, Math.max(RELIABILITY_TRAINS_MAX, TRAIN_LEGS_MAX)),
});

type RowData = z.infer<typeof Row>;

function rowOf(train: LedgerTrain, answer: TrainReliability | undefined): RowData {
  const base = {
    category: train.category,
    number: shortOrNull(train.number),
    line: shortOrNull(train.line),
    operator: nameOrNull(train.operator),
  };
  if (train.number === null || answer === undefined) {
    return { status: "not_checked", ...base, reason: train.unchecked ?? "no_number" };
  }
  if (answer.status === "missing") return { status: "missing", ...base, reason: answer.reason };
  return {
    status: "known",
    ...base,
    punctual6Percent: percent(answer.punctual6),
    observedArrivals: answer.observedArrivals,
    runs: answer.runs,
    firstDay: answer.firstDay,
  };
}

/** A train asked for by handle or by category and number, as the route takes it. */
function keyOf(
  train: { train: string } | z.output<typeof TrainKey>,
  scope: RunScope,
  path: string,
): LedgerTrain {
  if (!("train" in train)) {
    return {
      category: train.category,
      number: train.number,
      line: null,
      operator: train.operator ?? null,
      unchecked: null,
    };
  }
  const entry = scope.resolve(train.train, "train", path);
  if (entry.category === undefined || entry.number === undefined) {
    throw new ToolFailure(
      toolError("invalid_input", {
        issues: [
          { path, message: `${train.train} is not known well enough; read it with train_status` },
        ],
      }),
    );
  }
  const operator = entry.operatorName ?? null;
  return {
    category: entry.category,
    number: entry.number,
    line: null,
    operator: operator !== null && RELIABILITY_OPERATOR.test(operator) ? operator : null,
    unchecked: entry.number === null ? "no_number" : null,
  };
}

export const journeyReliability = defineTool({
  name: "journey_reliability",
  description: [
    "How punctual trains have been over the last 30 Berlin days: for each train (category and number, or every train of a journey handle J1), the share of observed arrivals less than 6 minutes late, with the arrivals, runs and first day behind it.",
    "This is the only meaning of 'reliable' GerLines can give: it says nothing about catching a connection.",
    "Takes a J handle (journey, from journeys), or a list of trains, each a T handle (train, from find, train_status or journeys) or a category with a train number as text.",
    "Every train of a journey gets a row in its order. missing has a reason: no_observations, ambiguous (several operators, pass operator), unavailable. not_checked means the train has no number the route can look up (no_number, unusable_number): say its punctuality is not known.",
  ].join(" "),
  input: ReliabilityInput,
  data: ReliabilityData,
  budget: { typicalChars: 600, worstChars: 2_500, ceilingChars: 45_488 },
  sources: SOURCES.statistics,
  async run(input, scope) {
    const trains = input.journey
      ? scope.resolve(input.journey, "journey", "journey").trains
      : (input.trains ?? []).map((train, i) => keyOf(train, scope, `trains.${i}.train`));
    const asked = trains.filter((train) => train.number !== null);
    if (asked.length === 0) {
      return {
        data: { period: null, trains: trains.map((train) => rowOf(train, undefined)) },
        source: { dataTime: null, dataTimeKind: "none", sourcesInAnswer: false, sources: [] },
      };
    }
    const query = new URLSearchParams();
    for (const train of asked) {
      query.append(
        "train",
        [train.category, train.number, ...(train.operator ? [train.operator] : [])].join("~"),
      );
    }
    const answer = await scope.read(
      JourneyReliabilityResponse,
      JOURNEY_RELIABILITY_PATH,
      JOURNEY_RELIABILITY_PATH,
      query,
    );
    let next = 0;
    return {
      data: {
        period: answer.period,
        trains: trains.map((train) => {
          if (train.number === null) return rowOf(train, undefined);
          const row = rowOf(train, answer.trains[next]);
          next += 1;
          return row;
        }),
      },
      source: {
        dataTime: berlinTimeOrNull(answer.refreshedAt),
        dataTimeKind:
          answer.refreshedAt === null ? ("none" as const) : ("reliability_refreshed" as const),
        ...blockSources(answer.sources, SOURCES.statistics),
      },
    };
  },
});
