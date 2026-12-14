import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createDatabase,
  type DB,
  migrateUp,
  redactDatabaseUrl,
  resolveDatabaseUrl,
  withDatabase,
} from "@gerlines/db";
import { type Kysely, sql } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Matcher } from "../realtime/matcher.ts";
import { type StaticTrip, Timetable } from "../realtime/timetable.ts";
import { PayloadStore } from "../storage/payload-store.ts";
import { linkRecordedDays } from "./link-days.ts";
import { lockNoticeDays, NOTICE_DAY_LOCK } from "./link-store.ts";
import { parseRecordedDays } from "./parse-days.ts";
import { fingerprints } from "./report.ts";

const serverUrl = resolveDatabaseUrl(process.env);
const required =
  process.env.GERLINES_DB_TESTS === "required" || ["1", "true"].includes(process.env.CI ?? "");

async function reachable(): Promise<boolean> {
  const client = new pg.Client({ connectionString: serverUrl, connectionTimeoutMillis: 3_000 });
  try {
    await client.connect();
    return true;
  } catch (error) {
    const code = (error as { code?: string }).code ?? "";
    if (["ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH"].includes(code)) return false;
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const available = await reachable();
if (!available && required) {
  throw new Error(
    `database ${redactDatabaseUrl(serverUrl)} is not reachable and tests are required`,
  );
}

const FIXTURES = new URL("../../test/fixtures/signals/", import.meta.url);
const RUNS: Readonly<Record<string, string>> = {
  "db-iris-fchg-8000105": "0199f000-0000-7000-8000-000000000221",
  "db-iris-plan-8000105": "0199f000-0000-7000-8000-000000000222",
};
const RECORDED: readonly (readonly [string, "hour" | "day", string, string])[] = [
  [
    "db-iris-fchg-8000105",
    "hour",
    "iris-fchg-8000105-20261111T000004Z.xml",
    "2026-11-11T00:00:04.621Z",
  ],
  [
    "db-iris-plan-8000105",
    "day",
    "iris-plan-8000105-20261111T010105Z.xml",
    "2026-11-11T01:01:05.875Z",
  ],
  [
    "db-iris-plan-8000105",
    "day",
    "iris-plan-8000105-20261111T040107Z.xml",
    "2026-11-11T04:01:07.089Z",
  ],
  [
    "db-iris-fchg-8000105",
    "hour",
    "iris-fchg-8000105-20261111T070004Z.xml",
    "2026-11-11T07:00:04.697Z",
  ],
  [
    "db-iris-fchg-8000105",
    "hour",
    "iris-fchg-8000105-20261111T070304Z.xml",
    "2026-11-11T07:03:04.836Z",
  ],
  [
    "db-iris-plan-8000105",
    "day",
    "iris-plan-8000105-20261111T190107Z.xml",
    "2026-11-11T19:01:07.484Z",
  ],
];

async function record(root: string): Promise<void> {
  const stores = new Map<string, PayloadStore>();
  for (const [source, period, file, at] of RECORDED) {
    const store =
      stores.get(source) ??
      new PayloadStore({ root, source, writer: "live", period, contentType: "application/xml" });
    stores.set(source, store);
    const payload = await readFile(new URL(file, FIXTURES));
    await store.storePayload(
      {
        v: 1,
        type: "fetch",
        source,
        run: RUNS[source] as string,
        writer: "live",
        url: `https://apis.deutschebahn.com/db-api-marketplace/apis/timetables/v1/${source.split("-")[2]}/8000105`,
        method: "GET",
        startedAt: at,
        observedAt: at,
        durationMs: 50,
        status: 200,
        headers: {},
      },
      payload,
      createHash("sha256").update(payload).digest("hex"),
      Date.parse(at),
    );
  }
  for (const store of stores.values()) await store.close();
}

const FRANKFURT = 8000105;
const MANNHEIM = 8000244;
const place = (eva: number) => `00000000-0000-5000-8000-${String(eva).padStart(12, "0")}`;
const H = 3600;

function trip(
  tripKey: string,
  trainNumber: string,
  categoryCode: string,
  serviceKey: string,
  arrivals: number[],
  departures: number[],
): StaticTrip {
  return {
    tripKey,
    routeKey: "R",
    serviceKey,
    operatorId: "op",
    trainNumber,
    categoryCode,
    isForeign: false,
    stopPoints: [`p${MANNHEIM}`, `p${FRANKFURT}`],
    stopPlaces: [place(MANNHEIM), place(FRANKFURT)],
    stopSequences: Int32Array.from([0, 1]),
    arrivals: Int32Array.from(arrivals),
    departures: Int32Array.from(departures),
  };
}

/** Runs of the trains the recorded Frankfurt answers name, at their planned times in local time (one is invented). */
const ICE_INVENTED = trip(
  "ICE_INVENTED",
  "997467",
  "hsr",
  "D10",
  [15 * H, 21 * H + 2220],
  [15 * H, 21 * H + 2580],
);
const ICE9558 = trip("ICE9558", "9558", "hsr", "D11", [5 * H, 5 * H + 3240], [5 * H, 5 * H + 3240]);
const RB15444 = trip("RB15444", "15444", "reg", "D11", [7 * H, 8 * H + 780], [7 * H, 8 * H + 780]);

function matcher(trips: StaticTrip[]): Matcher {
  const day = (date: string) => ({
    weekdays: 0,
    startDate: null,
    endDate: null,
    added: new Set([date]),
    removed: new Set<string>(),
  });
  return new Matcher(
    new Timetable({
      feedVersionId: 2,
      feedVersion: "v2",
      publishedOn: "2026-11-02",
      trips,
      calendars: new Map([
        ["D10", day("2026-11-10")],
        ["D11", day("2026-11-11")],
      ]),
      routes: new Map(),
      stopPoints: new Map(
        [MANNHEIM, FRANKFURT].map((eva) => [
          `p${eva}`,
          { stopPlaceId: place(eva), platform: null },
        ]),
      ),
      stopPlaces: new Map(
        [MANNHEIM, FRANKFURT].map((eva) => [
          place(eva),
          {
            name: String(eva),
            eva,
            uic: null,
            lon: null,
            lat: null,
            countryCode: "DE",
            dhid: null,
          },
        ]),
      ),
      delfiStopPoints: new Map(),
      delfiStopPlaces: new Map(),
    }),
  );
}

const INVENTED_STOP = "-9999000000000000008-2611101848-17";
const RB_STOP = "-3780156030550027616-2611110639-22";

describe.skipIf(!available)("signals link against a throwaway database", () => {
  const name = `gerlines_test_${randomBytes(6).toString("hex")}`;
  const databaseUrl = withDatabase(serverUrl, name);
  let admin: pg.Client;
  let db: Kysely<DB>;
  let root: string;
  const neutralKey = Buffer.from("0123456789abcdef0123456789abcdef", "utf8");
  const parse = () =>
    parseRecordedDays(db, {
      root,
      from: "2026-11-11",
      to: "2026-11-11",
      iris: true,
      fasta: false,
      neutralKey,
    });
  const link = (trips = [ICE_INVENTED, ICE9558, RB15444]) =>
    linkRecordedDays(db, {
      root,
      from: "2026-11-10",
      to: "2026-11-11",
      matcherFor: async () => matcher(trips),
    });

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: serverUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(name)} TEMPLATE template0`);
    await migrateUp({ databaseUrl, lockWaitMs: 10_000 });
    db = createDatabase({
      databaseUrl,
      applicationName: "gerlines-signals-test",
      maxConnections: 2,
    });
    root = await mkdtemp(join(tmpdir(), "gerlines-links-"));
    await record(root);
    await parse();
  });

  afterAll(async () => {
    await db?.destroy();
    await admin?.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(name)} WITH (FORCE)`);
    await admin?.end();
    await rm(root, { recursive: true, force: true });
  });

  const links = async () =>
    (
      await sql<{
        stop_key: string;
        outcome: string;
        trip_instance_id: string | null;
        stop_index: number | null;
        method: string | null;
        reason: string | null;
      }>`SELECT stop_key, outcome, trip_instance_id, stop_index, method, reason FROM notice_link ORDER BY stop_key`.execute(
        db,
      )
    ).rows;

  const noticeTrips = async (stopKey: string) =>
    (
      await sql<{ kind: string; trip_instance_id: string | null; stop_index: number | null }>`
        SELECT kind, trip_instance_id, stop_index FROM train_notice WHERE stop_key = ${stopKey}
         ORDER BY kind, notice_key`.execute(db)
    ).rows;

  it("counts no reach for a day the link pass has not read", async () => {
    const reach = await sql<{
      n: number;
    }>`SELECT count(*)::int AS n FROM notice_link_reach`.execute(db);
    expect(reach.rows[0]?.n).toBe(0);
  });

  it("refuses a link chosen only by the kind IRIS names", async () => {
    await expect(
      sql`INSERT INTO notice_link (service_date, source_id, stop_key, outcome, trip_instance_id, stop_index, method,
            decided_by, competitors, reason, known_at, producer, linked_at)
          VALUES ('2026-11-11', 'db-iris', '-1-2611110900-1', 'linked', '00000000-0000-5000-8000-000000000317', 0,
            'train_number', 'kind', 1, NULL, now(), 'signals-link@1', now())`.execute(db),
    ).rejects.toThrow(/notice_link_linked_choice/);
  });

  it("keeps a parse and a link pass of one day apart", async () => {
    const other = createDatabase({ databaseUrl, applicationName: "gerlines-signals-test" });
    try {
      await db.transaction().execute(async (trx) => {
        await lockNoticeDays(trx, ["2026-11-11"]);
        const free = await sql<{ free: boolean }>`
          SELECT pg_try_advisory_lock(${NOTICE_DAY_LOCK}, ('2026-11-11'::date - date '2000-01-01')) AS free`.execute(
          other,
        );
        expect(free.rows[0]?.free).toBe(false);
      });
    } finally {
      await other.destroy();
    }
  });

  it("links every recorded IRIS stop of the days by the train number, or says why not", async () => {
    const reports = await link();
    expect(reports.map((report) => report.day)).toEqual(["2026-11-10", "2026-11-11"]);
    const runInvented = matcher([ICE_INVENTED]).timetable.runsOn("2026-11-10").get("ICE_INVENTED");
    const runRb = matcher([RB15444]).timetable.runsOn("2026-11-11").get("RB15444");
    const rows = new Map((await links()).map((row) => [row.stop_key, row]));
    expect(rows.get(INVENTED_STOP)).toMatchObject({
      outcome: "linked",
      trip_instance_id: runInvented?.instanceId,
      stop_index: 1,
      method: "train_number",
      reason: null,
    });
    expect(rows.get(RB_STOP)).toMatchObject({
      outcome: "linked",
      trip_instance_id: runRb?.instanceId,
      stop_index: 1,
    });
    expect(rows.get("7677711505024571572-2611112232-11")).toMatchObject({
      outcome: "unmatched",
      reason: "train_number_not_in_timetable",
    });
    expect(rows.get("7545576513225867998-2611111113-4")).toMatchObject({
      outcome: "unmatched",
      reason: "no_planned_stop_known",
    });
  });

  it("links a notice whose cause involves persons like any other and counts it in no reach", async () => {
    const runInvented = matcher([ICE_INVENTED]).timetable.runsOn("2026-11-10").get("ICE_INVENTED");
    const notices = await noticeTrips(INVENTED_STOP);
    expect(notices.map((row) => row.kind)).toContain("neutral");
    for (const row of notices) {
      expect(row).toMatchObject({ trip_instance_id: runInvented?.instanceId, stop_index: 1 });
    }
    const counts = await sql<{ day: string; statistic: number; reach: number; neutral: number }>`
      SELECT d::text AS day,
             (SELECT count(*)::int FROM train_notice_statistic s WHERE s.service_date = d) AS statistic,
             (SELECT coalesce(sum(notices), 0)::int FROM notice_link_reach r WHERE r.service_date = d) AS reach,
             (SELECT count(*)::int FROM train_notice n WHERE n.service_date = d AND n.kind = 'neutral') AS neutral
        FROM unnest(ARRAY['2026-11-10', '2026-11-11']::date[]) AS d ORDER BY d`.execute(db);
    for (const row of counts.rows) expect(row.reach).toBe(row.statistic);
    expect(counts.rows[0]?.neutral).toBeGreaterThan(0);
    const reach = await sql<{ train_class: string; notices: number; by_train_number: number }>`
      SELECT train_class, notices, by_train_number FROM notice_link_reach
       WHERE service_date = '2026-11-10' ORDER BY train_class`.execute(db);
    expect(reach.rows).toEqual([
      {
        train_class: "F",
        notices: counts.rows[0]?.statistic,
        by_train_number: counts.rows[0]?.statistic,
      },
    ]);
  });

  it("writes nothing on a second pass over the same answers", async () => {
    const before = await fingerprints(db);
    const again = await link();
    expect(again.map((report) => [report.rowsChanged, report.noticesChanged])).toEqual([
      [0, 0],
      [0, 0],
    ]);
    expect(await fingerprints(db)).toEqual(before);
  });

  it("gives a notice parsed after the pass its link on the parse, also inside a compressed chunk", async () => {
    await sql`SELECT compress_chunk(c, if_not_compressed => true) FROM show_chunks('train_notice') c`.execute(
      db,
    );
    await sql`UPDATE train_notice SET trip_instance_id = NULL, stop_index = NULL WHERE stop_key = ${RB_STOP}`.execute(
      db,
    );
    expect((await noticeTrips(RB_STOP)).every((row) => row.trip_instance_id === null)).toBe(true);
    await parse();
    const runRb = matcher([RB15444]).timetable.runsOn("2026-11-11").get("RB15444");
    for (const row of await noticeTrips(RB_STOP)) {
      expect(row).toMatchObject({ trip_instance_id: runRb?.instanceId, stop_index: 1 });
    }
  });

  it("leaves the links of a day alone when no timetable of that day is loaded, and says so", async () => {
    const before = await fingerprints(db);
    const reports = await linkRecordedDays(db, {
      root,
      from: "2026-11-10",
      to: "2026-11-10",
      matcherFor: async () => null,
    });
    expect(reports).toEqual([
      expect.objectContaining({ day: "2026-11-10", skipped: "no_timetable" }),
    ]);
    expect(await fingerprints(db)).toEqual(before);
  });

  it("takes the link back from every notice of a stop a later pass no longer links", async () => {
    await link([ICE_INVENTED, ICE9558]);
    expect((await links()).find((row) => row.stop_key === RB_STOP)).toMatchObject({
      outcome: "unmatched",
      trip_instance_id: null,
      reason: "train_number_not_in_timetable",
    });
    expect((await noticeTrips(RB_STOP)).every((row) => row.trip_instance_id === null)).toBe(true);
    const reach = await sql<{ notices: number; by_train_number: number; unmatched: number }>`
      SELECT notices, by_train_number, unmatched FROM notice_link_reach
       WHERE service_date = '2026-11-11' AND train_class = 'N'`.execute(db);
    expect(reach.rows[0]).toMatchObject({ by_train_number: 0 });
    expect(reach.rows[0]?.unmatched).toBe(reach.rows[0]?.notices);
  });
});
