import { TrainCategory } from "@gerlines/schema";
import {
  STATS_PATHS,
  type StatsSegmentFigures,
  StatsTrainNumber,
  StatsTrainSegments,
} from "@gerlines/schema/stats";
import { z } from "zod";
import { toolError } from "../errors.ts";
import { capped, tenthMinutes } from "../format.ts";
import { table } from "../table.ts";
import { nameOrNull, ownText } from "../text.ts";
import { defineTool, ToolFailure } from "../tool.ts";
import {
  categories,
  count,
  minutes,
  operatorHandle,
  SOURCES,
  tenths,
  thirdPartyName,
  trainHandle,
} from "./common.ts";
import {
  Freshness,
  freshnessOf,
  OperatorRef,
  operatorRef,
  Period,
  periodInput,
  periodIssues,
  periodQuery,
  statsSource,
} from "./stats-shared.ts";

export const SEGMENTS_DEFAULT = 12;
export const SEGMENTS_MAX = 25;
const GROUPS_SHOWN = 5;

const SegmentInput = z
  .strictObject({
    train: trainHandle
      .optional()
      .describe("A T handle: its number, category and operator when known"),
    number: StatsTrainNumber.optional().describe(
      "A train number as text, such as 705; never read as a handle",
    ),
    operator: operatorHandle
      .optional()
      .describe("An O handle from an earlier stats or segment_profile result"),
    ...periodInput,
    offset: z.int().min(0).max(99).optional().describe("Skip this many segments, to page on"),
    limit: z
      .int()
      .min(1)
      .max(SEGMENTS_MAX)
      .optional()
      .describe(`Most segments, ${SEGMENTS_DEFAULT} when left out`),
  })
  .superRefine((input, context) => {
    if ((input.train === undefined) === (input.number === undefined)) {
      context.addIssue({ code: "custom", path: ["train"], message: "give either train or number" });
    }
    const period = periodIssues(input);
    if (period) context.addIssue({ code: "custom", path: ["from"], message: period });
  });

const Figures = z.union([
  z.strictObject({
    status: z.literal("known"),
    runs: count,
    medianGainMinutes: minutes.describe(
      "Delay gained over the segment by half the legs; negative is time made up",
    ),
    p80GainMinutes: minutes,
    meanGainMinutes: minutes,
    speed: z.union([
      z.strictObject({
        status: z.literal("known"),
        legs: count,
        meanKmh: tenths(z.number().min(0).max(999.9)),
        medianKmh: tenths(z.number().min(0).max(999.9)),
      }),
      z.strictObject({
        status: z.literal("missing"),
        legs: count,
        reason: z.enum(["no_distance", "too_few_runs"]),
      }),
    ]),
  }),
  z.strictObject({
    status: z.literal("missing"),
    runs: count,
    reason: z.enum(["no_runs", "too_few_runs", "no_gains"]),
  }),
]);

const SegmentData = z.strictObject({
  number: z
    .string()
    .max(12)
    .regex(/^[0-9A-Za-z]{1,12}$/),
  period: Period,
  operator: operatorHandle.nullable(),
  categories: categories.nullable(),
  groups: z.strictObject({
    total: count,
    table: table(
      z.strictObject({
        category: TrainCategory.nullable(),
        operator: OperatorRef.nullable(),
        runs: count,
        shown: z.boolean().describe("The group this profile describes"),
      }),
      GROUPS_SHOWN,
    ),
  }),
  route: z.strictObject({ runs: count, patternRuns: count }),
  minRuns: count,
  segmentsTotal: count,
  offset: count,
  truncatedByApi: z.boolean(),
  segments: table(
    z.strictObject({
      position: count,
      onRoute: z.boolean().describe("On the number's most frequent stop sequence"),
      from: thirdPartyName.nullable(),
      to: thirdPartyName.nullable(),
      thisTrain: Figures,
      allTrains: Figures,
    }),
    SEGMENTS_MAX,
  ),
  note: ownText(600),
  freshness: Freshness,
});

function figuresOf(figures: StatsSegmentFigures): z.infer<typeof Figures> {
  if (figures.status === "missing") return figures;
  const speed = figures.speed;
  return {
    status: "known",
    runs: figures.runs,
    medianGainMinutes: tenthMinutes(figures.medianGainS),
    p80GainMinutes: tenthMinutes(figures.p80GainS),
    meanGainMinutes: tenthMinutes(figures.meanGainS),
    speed:
      speed.status === "known"
        ? {
            status: "known",
            legs: speed.legs,
            meanKmh: Math.round(speed.meanKmh * 10) / 10,
            medianKmh: Math.round(speed.medianKmh * 10) / 10,
          }
        : speed,
  };
}

export const segmentProfile = defineTool({
  name: "segment_profile",
  description: [
    "Where a train number gains or loses time: for each segment between two consecutive stops, the delay this number gains (median, 80th percentile, mean, in minutes, positive is time lost) against all trains on the same segment, with speeds, over a period (today when no dates are given).",
    "Segments of the number's usual route come first in order (onRoute), then its other legs. Figures need at least minRuns runs, else they are missing with a reason.",
    "A number shared by several trains is profiled for one group only (shown); pass operator to choose.",
    "Takes a T handle (train, from find, train_status or journeys) or a train number as text (number, never read as a handle), and an O handle (operator) from an earlier stats or segment_profile result.",
  ].join(" "),
  input: SegmentInput,
  data: SegmentData,
  budget: { typicalChars: 5_400, worstChars: 8_200, ceilingChars: 59_809 },
  sources: SOURCES.statistics,
  async run(input, scope) {
    const train = input.train ? scope.resolve(input.train, "train", "train") : null;
    const number = train ? (train.number ?? null) : (input.number ?? null);
    if (number === null) {
      throw new ToolFailure(
        toolError("invalid_input", {
          issues: [
            {
              path: "train",
              message: `the number of ${input.train} is not known; read it with train_status`,
            },
          ],
        }),
      );
    }
    const chosen = input.operator ? scope.resolve(input.operator, "operator", "operator") : null;
    const operatorId = chosen?.id ?? train?.operatorId ?? null;
    const query = periodQuery({
      ...input,
      categories: input.categories ?? (train?.category ? [train.category] : undefined),
    });
    if (operatorId) query.set("operator", operatorId);
    const answer = await scope.read(
      StatsTrainSegments,
      STATS_PATHS.trainSegments,
      `/api/v1/stats/trains/${encodeURIComponent(number)}/segments`,
      query,
    );
    const operator =
      operatorId === null
        ? null
        : {
            handle: scope.ledger.register({ kind: "operator", id: operatorId, label: operatorId }),
          };
    const offset = input.offset ?? 0;
    const segments = answer.segments.slice(offset, offset + (input.limit ?? SEGMENTS_DEFAULT));
    const groups = capped(answer.groups, GROUPS_SHOWN);
    return {
      data: {
        number: answer.number,
        period: answer.period,
        operator: operator?.handle ?? null,
        categories: answer.categories,
        groups: {
          total: groups.total,
          table: groups.items.map((group) => ({
            category: group.category,
            operator: operatorRef(group.operator, scope.ledger),
            runs: group.runs,
            shown: group.shown,
          })),
        },
        route: answer.route,
        minRuns: answer.minRuns,
        segmentsTotal: answer.segments.length,
        offset,
        truncatedByApi: answer.truncated,
        segments: segments.map((segment) => ({
          position: segment.position,
          onRoute: segment.onRoute,
          from: nameOrNull(segment.from.name),
          to: nameOrNull(segment.to.name),
          thisTrain: figuresOf(segment.train),
          allTrains: figuresOf(segment.all),
        })),
        note: answer.note,
        freshness: freshnessOf(answer.freshness),
      },
      source: statsSource(answer.freshness, answer.sources),
    };
  },
});
