import type { HandleKind } from "../src/ledger.ts";
import type { ToolErrorCode, ToolName } from "../src/result.ts";

/** How a size budget uses a step: its typical or its worst recorded answer. */
export type BudgetRole = "typical" | "worst" | "both";

export interface Step {
  readonly tool: ToolName;
  readonly input: Record<string, unknown>;
  readonly role?: BudgetRole;
  /** The error the step must give; success when left out. */
  readonly error?: ToolErrorCode;
}

/**
 * Which API answers a conversation is recorded from: `server` the API process on the database
 * with its clock on the recorded day, `server-now` the API process with the real clock (the data
 * status), `trains` the API's own train route over rendered live details, `journeys:<file>` the
 * API's own journeys route over a recorded MOTIS answer among the API's own test fixtures (the recorder reads it, no test does).
 */
export type Target =
  | "server"
  | "server-now"
  | "trains"
  | `journeys:${string}`
  | "journeys:reject-404";

/** A train the viewer has open, chosen by the recorder from the rendered details. */
export type SeedChoice = "train-typical" | "train-worst" | "train-unknown";

/**
 * The database a conversation is recorded on, with the API clock of its recording:
 * `gerlines_test32` holds one full service day, 2026-10-25 (clock 2026-10-25T16:00Z);
 * `gerlines_test72` holds 30 days of rollups for long-distance and high-speed trains, 2025-11-01 to
 * 2025-11-30 (clock 2025-11-30T20:00Z); `gerlines_test71` holds segment rollups of 5 days in November
 * 2025 (same clock).
 */
export type RecordedOn = "gerlines_test32" | "gerlines_test72" | "gerlines_test71";

export interface SeedEntry {
  readonly kind: HandleKind;
  readonly id: string;
  readonly label: string;
}

export interface Conversation {
  readonly id: string;
  readonly note: string;
  readonly target: Target;
  readonly database?: RecordedOn;
  readonly seed?: SeedChoice | readonly SeedEntry[];
  readonly steps: readonly Step[];
}

const NOVEMBER = { from: "2025-11-01", to: "2025-11-30" } as const;

export const ALL_STATS_SECTIONS = [
  "byCategory",
  "byDay",
  "byHour",
  "byLand",
  "byOperator",
  "delayHistogram",
] as const;

export const CONVERSATIONS: readonly Conversation[] = [
  {
    id: "find-station",
    note: "a station by its usual name, then the station tool",
    target: "server",
    steps: [
      { tool: "find", input: { query: "Köln Hbf" }, role: "typical" },
      { tool: "station", input: { station: "S1" }, role: "worst" },
    ],
  },
  {
    id: "find-typo",
    note: "a station with a typo and no umlaut",
    target: "server",
    steps: [{ tool: "find", input: { query: "Frankfrut Hbf", kinds: ["station"] } }],
  },
  {
    id: "find-line",
    note: "a line name shared by several operators",
    target: "server",
    steps: [{ tool: "find", input: { query: "RE1", limit: 8 } }],
  },
  {
    id: "find-place-polish",
    note: "a place by its Polish exonym",
    target: "server",
    steps: [{ tool: "find", input: { query: "Monachium", language: "pl" } }],
  },
  {
    id: "find-many",
    note: "a broad query at the tool's largest limit",
    target: "server",
    steps: [
      { tool: "find", input: { query: "Berlin", limit: 8 } },
      { tool: "station", input: { station: "S1" }, role: "typical" },
    ],
  },
  {
    id: "find-trains",
    note: "a line name that also matches trains, at the largest limit",
    target: "server",
    steps: [{ tool: "find", input: { query: "S1", limit: 8 }, role: "worst" }],
  },
  {
    id: "find-nothing",
    note: "a query without any result",
    target: "server",
    steps: [{ tool: "find", input: { query: "Qwxzyk" } }],
  },
  {
    id: "train-typical",
    note: "the train of median result size among all trains running at the recorded instant",
    target: "trains",
    seed: "train-typical",
    steps: [{ tool: "train_status", input: { train: "T1" }, role: "typical" }],
  },
  {
    id: "train-worst",
    note: "the train of largest result size, with the widest stop window",
    target: "trains",
    seed: "train-worst",
    steps: [{ tool: "train_status", input: { train: "T1", stopsLimit: 20 }, role: "worst" }],
  },
  {
    id: "train-paging",
    note: "the largest train, the next window, and a stop of interest",
    target: "trains",
    seed: "train-worst",
    steps: [
      { tool: "train_status", input: { train: "T1" } },
      { tool: "train_status", input: { train: "T1", stopsFrom: 30, stopsLimit: 5, station: "S5" } },
    ],
  },
  {
    id: "train-unknown",
    note: "a train the live engine does not hold",
    target: "trains",
    seed: "train-unknown",
    steps: [{ tool: "train_status", input: { train: "T1" }, error: "not_found" }],
  },
  {
    id: "train-not-configured",
    note: "the API process without a live store",
    target: "server",
    steps: [
      { tool: "find", input: { query: "104", kinds: ["train"] } },
      { tool: "train_status", input: { train: "T1" }, error: "not_configured" },
    ],
  },
  {
    id: "stats-network-today",
    note: "network figures of the recorded day with the default breakdown",
    target: "server",
    steps: [{ tool: "stats", input: { scope: "network" }, role: "typical" }],
  },
  {
    id: "stats-network-all",
    note: "network figures of the three recorded days with every breakdown",
    target: "server",
    steps: [
      {
        tool: "stats",
        input: {
          scope: "network",
          from: "2026-10-24",
          to: "2026-10-26",
          include: [...ALL_STATS_SECTIONS],
        },
        role: "worst",
      },
    ],
  },
  {
    id: "stats-land",
    note: "a Land with categories and hours",
    target: "server",
    steps: [
      {
        tool: "stats",
        input: { scope: "land", land: "DE-NW", include: ["byCategory", "byHour"] },
      },
    ],
  },
  {
    id: "stats-station",
    note: "a station found by name, with operators",
    target: "server",
    steps: [
      { tool: "find", input: { query: "Köln Hbf", kinds: ["station"], limit: 1 } },
      {
        tool: "stats",
        input: { scope: "station", station: "S1", include: ["byCategory", "byOperator"] },
      },
    ],
  },
  {
    id: "stats-line-operator",
    note: "a line name run by many operators, narrowed to one of them",
    target: "server",
    steps: [
      { tool: "stats", input: { scope: "line", lineName: "S1" } },
      {
        tool: "stats",
        input: { scope: "line", lineName: "S1", operator: "O2", include: ["byDay"] },
      },
    ],
  },
  {
    id: "stats-train",
    note: "a train number shared by several trains",
    target: "server",
    steps: [
      { tool: "stats", input: { scope: "train", number: "2124", include: ["delayHistogram"] } },
    ],
  },
  {
    id: "stats-unknown-train",
    note: "a train number without any run: the route answers with no groups",
    target: "server",
    steps: [{ tool: "stats", input: { scope: "train", number: "ZZ999999" } }],
  },
  {
    id: "segments-typical",
    note: "the segment profile of an ICE on the recorded day",
    target: "server",
    steps: [{ tool: "segment_profile", input: { number: "104" }, role: "typical" }],
  },
  {
    id: "segments-worst",
    note: "the segment profile of the longest S-Bahn run at the tool's largest page; in column form the largest, since a row of missing figures carries a null for each column of known ones",
    target: "server",
    steps: [{ tool: "segment_profile", input: { number: "38131", limit: 25 }, role: "worst" }],
  },
  {
    id: "journeys-berlin-hamburg",
    note: "journeys between two stations found by name, then the punctuality of the first one's trains",
    target: "journeys:motis-plan-berlin-hamburg.json",
    steps: [
      { tool: "find", input: { query: "Berlin Hbf", kinds: ["station"], limit: 1 } },
      { tool: "find", input: { query: "Hamburg Hbf", kinds: ["station"], limit: 1 } },
      {
        tool: "journeys",
        input: { from: "S1", to: "S2", time: "2026-10-27T07:00:00+01:00" },
        role: "typical",
      },
      { tool: "journey_reliability", input: { journey: "J1" }, role: "typical" },
    ],
  },
  {
    id: "journeys-frankfurt-dresden",
    note: "journeys without high-speed trains, the tool's largest answer",
    target: "journeys:motis-plan-frankfurt-dresden-no-hsr.json",
    steps: [
      { tool: "find", input: { query: "Frankfurt (Main) Hbf", kinds: ["station"], limit: 1 } },
      { tool: "find", input: { query: "Dresden Hbf", kinds: ["station"], limit: 1 } },
      {
        tool: "journeys",
        input: {
          from: "S1",
          to: "S2",
          time: "2026-10-27T07:00:00+01:00",
          categories: ["ld", "night", "rfast", "reg", "sbahn"],
          results: 5,
        },
        role: "worst",
      },
      { tool: "journey_reliability", input: { journey: "J1" } },
    ],
  },
  {
    id: "journeys-v2",
    note: "journeys v2: a via station, the most reliable order, a transfer buffer",
    target: "journeys:motis-plan-berlin-hamburg.json",
    steps: [
      { tool: "find", input: { query: "Berlin Hbf", kinds: ["station"], limit: 1 } },
      { tool: "find", input: { query: "Hamburg Hbf", kinds: ["station"], limit: 1 } },
      { tool: "find", input: { query: "Hamburg-Harburg", kinds: ["station"], limit: 1 } },
      {
        tool: "journeys",
        input: {
          from: "S1",
          to: "S2",
          time: "2026-10-27T07:00:00+01:00",
          via: [{ station: "S3", stayMinutes: 0 }],
          sort: "mostReliable",
          transferBuffer: 5,
        },
      },
    ],
  },
  {
    id: "journeys-stop-not-found",
    note: "the router does not know a stop",
    target: "journeys:reject-404",
    steps: [
      { tool: "find", input: { query: "Berlin Hbf", kinds: ["station"], limit: 1 } },
      { tool: "find", input: { query: "Hamburg Hbf", kinds: ["station"], limit: 1 } },
      { tool: "journeys", input: { from: "S1", to: "S2" }, error: "stop_not_found" },
    ],
  },
  {
    id: "journeys-not-configured",
    note: "the API process without a router",
    target: "server",
    steps: [
      { tool: "find", input: { query: "Berlin Hbf", kinds: ["station"], limit: 1 } },
      { tool: "find", input: { query: "Hamburg Hbf", kinds: ["station"], limit: 1 } },
      { tool: "journeys", input: { from: "S1", to: "S2" }, error: "not_configured" },
    ],
  },
  {
    id: "reliability-trains",
    note: "punctuality of named trains, one of them unknown",
    target: "server",
    steps: [
      {
        tool: "journey_reliability",
        input: {
          trains: [
            { category: "hsr", number: "104" },
            { category: "hsr", number: "1205" },
            { category: "ld", number: "2163" },
            { category: "rfast", number: "82289" },
            { category: "sbahn", number: "38131" },
            { category: "reg", number: "18366" },
            { category: "ld", number: "8308" },
            { category: "hsr", number: "200" },
            { category: "hsr", number: "201" },
            { category: "reg", number: "99999" },
          ],
        },
        role: "worst",
      },
    ],
  },
  {
    id: "data-status",
    note: "the data status of the database now, with no live engine and no router",
    target: "server-now",
    steps: [{ tool: "data_status", input: {}, role: "both" }],
  },
  {
    id: "stats-line-handle",
    note: "a line found by name, its L handle narrowing the statistics to one operator",
    target: "server",
    steps: [
      { tool: "find", input: { query: "RE1", limit: 8 } },
      {
        tool: "stats",
        input: { scope: "line", line: "L2", include: ["byDay", "delayHistogram"] },
      },
    ],
  },
  {
    id: "stats-train-handle",
    note: "a train found by number, its T handle used for statistics and segments",
    target: "server",
    steps: [
      { tool: "find", input: { query: "104", kinds: ["train"], limit: 1 } },
      { tool: "stats", input: { scope: "train", train: "T1" } },
      { tool: "segment_profile", input: { train: "T1" } },
      { tool: "journey_reliability", input: { trains: [{ train: "T1" }] } },
    ],
  },
  {
    id: "month-network",
    note: "the network over 30 days with every breakdown",
    target: "server",
    database: "gerlines_test72",
    steps: [
      {
        tool: "stats",
        input: { scope: "network", ...NOVEMBER, include: [...ALL_STATS_SECTIONS] },
      },
    ],
  },
  {
    id: "month-train",
    note: "a train number of two operators over 30 days, with days and histogram",
    target: "server",
    database: "gerlines_test72",
    steps: [
      {
        tool: "stats",
        input: { scope: "train", number: "194", ...NOVEMBER, include: ["byDay", "delayHistogram"] },
      },
    ],
  },
  {
    id: "month-land",
    note: "a Land over 30 days with categories, days and hours",
    target: "server",
    database: "gerlines_test72",
    steps: [
      {
        tool: "stats",
        input: {
          scope: "land",
          land: "DE-NI",
          ...NOVEMBER,
          include: ["byCategory", "byDay", "byHour"],
        },
      },
    ],
  },
  {
    id: "month-reliability",
    note: "punctuality of ten long-distance trains over 30 days",
    target: "server",
    database: "gerlines_test72",
    steps: [
      {
        tool: "journey_reliability",
        input: {
          trains: [
            { category: "ld", number: "41" },
            ...["194", "151", "1001", "1002", "1003", "1004", "1005", "1006", "1007"].map(
              (number) => ({ category: "hsr", number }),
            ),
          ],
        },
      },
    ],
  },
  {
    id: "month-segments-typical",
    note: "the segment profile of a daily ICE over the five days with segment rollups",
    target: "server",
    database: "gerlines_test71",
    steps: [{ tool: "segment_profile", input: { number: "2913", ...NOVEMBER } }],
  },
  {
    id: "month-segments-worst",
    note: "the segment profile of a daily S-Bahn run of 81 segments: the page of 25 with most known figures of its own, the largest in row form",
    target: "server",
    database: "gerlines_test71",
    steps: [
      {
        tool: "segment_profile",
        input: { number: "7130", ...NOVEMBER, offset: 25, limit: 25 },
      },
    ],
  },
];
