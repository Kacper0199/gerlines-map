import type { NoticeRow, PayloadSpan, ReachRow, SignalStore } from "./store.ts";

/**
 * Notice rows as a query that judged nothing, or judged and forgot to null, would hand them over, for the persons
 * tests of every consumer of the notice reads. Everything is invented: the station Beispielstadt Hbf (EVA 9900001),
 * trains 990001 and up, the first of January 2030, message ids, texts and the trip.
 */
export const STATION = "0b8a3c0a-0000-5000-8000-000000009901";
export const STATION_EVA = 9900001;
export const TRIP = "0b8a3c0a-0000-5000-8000-000000009902";
export const AT = "2030-01-01T11:00:00Z";
export const HASHED_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const minute = (clock: string) => `2030-01-01T${clock}:00Z`;

function row(train: string, planned: string, overrides: Partial<NoticeRow>): NoticeRow {
  return {
    neutral: false,
    cause_code: "unknown",
    kind: "delay_cause",
    code: null,
    category: null,
    priority: 2,
    valid_from: minute("10:40"),
    valid_to: minute("13:40"),
    issued_at: minute("10:41"),
    detail: {},
    notice_key: "invented-message-10",
    message_count: null,
    first_observed_at: minute("10:43"),
    last_observed_at: minute("10:58"),
    ended_at: null,
    station_eva: STATION_EVA,
    train_category: "XX",
    train_number: train,
    train_line: null,
    scheduled_at: minute(planned),
    trip_instance_id: TRIP,
    stop_index: 3,
    link_method: "stops_and_times",
    source_id: "db-iris",
    ...overrides,
  };
}

/** What each planned train of the station may show: the neutral class once, another cause, or nothing. */
export const TRAINS = [
  { number: "990001", planned: "11:05", shows: "neutral" },
  { number: "990002", planned: "11:10", shows: "neutral" },
  { number: "990003", planned: "11:15", shows: "neutral" },
  { number: "990004", planned: "11:20", shows: "neutral" },
  { number: "990005", planned: "11:25", shows: "operational.preceding_train" },
  { number: "990006", planned: "11:30", shows: "nothing" },
] as const;

export const LEAKY_ROWS: readonly NoticeRow[] = [
  row("990001", "11:05", {
    neutral: true,
    cause_code: "external.emergency",
    kind: "neutral",
    code: 7,
    category: "POLIZEIEINSATZ",
    detail: { type: "h", text: "Personen im Gleis" },
    notice_key: HASHED_KEY,
    message_count: 3,
  }),
  row("990001", "11:05", {
    neutral: true,
    cause_code: "external.emergency",
    kind: "neutral",
    code: 2,
    notice_key: "invented-message-18",
    first_observed_at: minute("10:47"),
  }),
  row("990002", "11:10", { code: 67, notice_key: "invented-message-21" }),
  row("990003", "11:15", {
    kind: "him",
    category: "ERFUNDENE_KATEGORIE",
    notice_key: "invented-message-22",
  }),
  row("990004", "11:20", {
    code: 43,
    cause_code: "operational.preceding_train",
    notice_key: HASHED_KEY.replace(/^0/, "f"),
  }),
  row("990005", "11:25", {
    code: 43,
    cause_code: "operational.preceding_train",
    notice_key: "invented-message-23",
    valid_from: minute("09:10"),
    valid_to: minute("12:10"),
    issued_at: minute("09:11"),
    first_observed_at: minute("09:13"),
    last_observed_at: minute("09:28"),
    trip_instance_id: null,
    stop_index: null,
    link_method: null,
  }),
  row("990006", "14:30", {
    neutral: true,
    cause_code: "external.emergency",
    kind: "neutral",
    notice_key: "invented-message-24",
  }),
];

/** Anything of a persons row that no answer may hold. */
export const LEAKED = new RegExp(
  [
    HASHED_KEY,
    HASHED_KEY.replace(/^0/, "f"),
    "invented-message-1[078]",
    "invented-message-2[124]",
    "POLIZEIEINSATZ",
    "ERFUNDENE",
    "Personen",
    '"sourceCode":(?:7|2|67)\\b',
    "10:4[0137]",
    "10:58",
    "13:40",
    "stops_and_times",
  ].join("|"),
);

const REPLAYED: PayloadSpan = {
  first_at: "2030-01-01T00:00:00Z",
  last_at: "2030-01-01T10:59:00Z",
  last_processed_at: "2030-01-01T10:59:00Z",
};

/** The reads the two notice routes make, answered with the leaky rows whatever is asked. */
export function leakyStore(rows: readonly NoticeRow[] = LEAKY_ROWS): SignalStore {
  const reads = {
    station: async (id: string) =>
      id === STATION
        ? { stop_place_id: STATION, name: "Beispielstadt Hbf", eva: STATION_EVA }
        : null,
    payloadSpan: async () => REPLAYED,
    stationNotices: async () => [...rows],
    stationHasNotices: async () => true,
    trainExists: async (id: string) => id === TRIP,
    trainNotices: async () => [...rows],
    trainDayLinked: async () => true,
    trainReach: async (): Promise<ReachRow[]> => [],
  };
  return reads as unknown as SignalStore;
}
