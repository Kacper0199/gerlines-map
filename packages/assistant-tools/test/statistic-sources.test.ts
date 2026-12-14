import { ANSWER_VERSIONS_LISTED, type AnswerSource } from "@gerlines/schema/sources";
import { describe, expect, it } from "vitest";
import { ApiClient } from "../src/api-client.ts";
import { IdLedger } from "../src/ledger.ts";
import { SOURCES, STATISTIC_FEEDS_MAX } from "../src/tools/common.ts";
import { stats } from "../src/tools/stats.ts";
import { CONVERSATIONS } from "./cases.ts";
import { BASE_URL, replay } from "./conversation.ts";

/**
 * The realtime feeds the recorder records that observe stops (`recorderSources` of services/ingest with every key
 * set, less its two service alerts feeds) and the two backfilled archives, as the `source` table names them.
 */
const FEEDS = [
  "be-sncb-gtfs-rt",
  "ch-otd-gtfs-rt",
  "cz-czptt-gtfs-rt",
  "delfi-gtfs-rt",
  "delfi-gtfs-rt-deincr",
  "delfi-mobilithek-rt",
  "fr-sncf-gtfs-rt",
  "gtfsde-rt",
  "ovapi-train-updates",
  "pl-pkpic-gtfs-rt",
  "pl-trains-gtfs-rt",
  "vbb-gtfs-rt",
  "vbn-gtfs-rt",
  "piebro-deutsche-bahn-data",
  "bahn-vorhersage",
];

/** The recorded answer of a network statistic, its block replaced by every feed and the given timetable entries. */
async function answerWith(timetable: (base: AnswerSource) => AnswerSource[]) {
  const conversation = CONVERSATIONS.find((c) => c.id === "stats-network-all");
  if (!conversation) throw new Error("missing case");
  const run = await replay(conversation);
  const body = structuredClone(run.fixture.exchanges[0]?.body) as { sources: AnswerSource[] };
  const observed = body.sources.find((source) => source.role === "observations");
  const version = body.sources.find((source) => source.role === "timetable");
  if (!observed || !version) throw new Error("the recording names no feed or timetable");
  body.sources = [
    ...timetable(version),
    ...FEEDS.map((id) => ({ ...observed, id, name: `Feed ${id}`, attribution: `Feed ${id}` })),
  ];
  const result = await stats.execute(conversation.steps[0]?.input, {
    api: new ApiClient({
      baseUrl: BASE_URL,
      fetch: async () => new Response(JSON.stringify(body), { status: 200 }),
    }),
    ledger: new IdLedger(),
  });
  return { block: body.sources, result };
}

describe("a statistic of any length within its tool's cap", () => {
  it("holds every recorded feed, both archives and as many timetable entries as the API lists", () => {
    expect(FEEDS.length).toBeLessThanOrEqual(STATISTIC_FEEDS_MAX);
    expect(SOURCES.statistics.max).toBe(20);
    expect(SOURCES.statistics.max).toBe(STATISTIC_FEEDS_MAX + ANSWER_VERSIONS_LISTED);
  });

  it("answers four weeks of four weekly timetables with each version listed", async () => {
    const { block, result } = await answerWith((base) =>
      Array.from({ length: ANSWER_VERSIONS_LISTED }, (_, week) => ({
        ...base,
        version: `2026-10-0${week + 1}T00:00:00`,
      })),
    );
    expect(block).toHaveLength(FEEDS.length + ANSWER_VERSIONS_LISTED);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.provenance.sources).toHaveLength(FEEDS.length + ANSWER_VERSIONS_LISTED);
  });

  it("answers two months of nine weekly timetables, named in one entry, instead of refusing them", async () => {
    const { result } = await answerWith((base) => [
      {
        ...base,
        version: null,
        from: "2026-09-01",
        to: "2026-10-31",
        versions: { count: 9, first: "2026-08-29T00:00:00", last: "2026-10-24T10:00:00" },
      },
    ]);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.provenance.sources).toHaveLength(FEEDS.length + 1);
    expect(result.provenance.sources.find((source) => source.role === "timetable")).toMatchObject({
      version: null,
      versions: { count: 9 },
    });
  });
});
