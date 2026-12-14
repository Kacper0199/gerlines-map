import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createDatabase,
  type DB,
  getStatus,
  migrateDown,
  migrateUp,
  redactDatabaseUrl,
  resolveDatabaseUrl,
  withDatabase,
} from "@gerlines/db";
import {
  HARMLESS_HIM_CATEGORIES,
  MAPPED_IRIS_CODE_MAX,
  NEUTRAL_HIM_CATEGORIES,
  NEUTRAL_IRIS_CODES,
  noticeSourceInvolvesPersons,
} from "@gerlines/schema/signals/persons";
import { type Kysely, sql } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseIrisTimetable } from "../db-apis/iris.ts";
import type { SegmentPeriod } from "../storage/paths.ts";
import { PayloadStore } from "../storage/payload-store.ts";
import { CAUSE_CODES, causeMapRows, labelKeyOf, NEUTRAL_CAUSE } from "./causes.ts";
import { keyFingerprint, NoticeBook, type NoticeRow } from "./iris-notices.ts";
import { parseRecordedDays } from "./parse-days.ts";
import { fingerprints, signalsReport } from "./report.ts";
import {
  dropNeutralVersions,
  type GuardRefusals,
  rewriteNeutralized,
  upsertNotices,
} from "./store.ts";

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
    if (
      ["ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH"].includes(code) ||
      /timeout/i.test(String(error))
    )
      return false;
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const available = await reachable();
if (!available && required) {
  throw new Error(
    `database ${redactDatabaseUrl(serverUrl)} is not reachable and database tests are required`,
  );
}

const FIXTURES = new URL("../../test/fixtures/signals/", import.meta.url);
const RUNS: Readonly<Record<string, string>> = {
  "db-iris-fchg-8000105": "0199f000-0000-7000-8000-000000000121",
  "db-iris-plan-8000105": "0199f000-0000-7000-8000-000000000122",
  "db-fasta-facilities": "0199f000-0000-7000-8000-000000000123",
};

/** The fixtures as the recorder stored them: source, file, observed time. */
const RECORDED: readonly {
  source: string;
  period: SegmentPeriod;
  file: string;
  at: string;
  url: string;
  payload?: Buffer;
}[] = [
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
  ["db-fasta-facilities", "day", "fasta-20261111T023731Z.json", "2026-11-11T02:37:31.180Z"],
  ["db-fasta-facilities", "day", "fasta-20261111T025230Z.json", "2026-11-11T02:52:30.158Z"],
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
].map(([source, period, file, at]) => ({
  source: source as string,
  period: period as SegmentPeriod,
  file: file as string,
  at: at as string,
  url: `https://apis.deutschebahn.com/db-api-marketplace/apis/${
    source === "db-fasta-facilities"
      ? "fasta/v2/facilities"
      : `timetables/v1/${(source as string).split("-")[2]}/8000105`
  }`,
}));

async function record(root: string, items: typeof RECORDED = RECORDED): Promise<void> {
  const stores = new Map<string, PayloadStore>();
  for (const item of items) {
    const store =
      stores.get(item.source) ??
      new PayloadStore({
        root,
        source: item.source,
        writer: "live",
        period: item.period,
        contentType: item.file.endsWith(".json") ? "application/json" : "application/xml",
      });
    stores.set(item.source, store);
    const payload = item.payload ?? (await readFile(new URL(item.file, FIXTURES)));
    await store.storePayload(
      {
        v: 1,
        type: "fetch",
        source: item.source,
        run: RUNS[item.source] as string,
        writer: "live",
        url: item.url,
        method: "GET",
        startedAt: item.at,
        observedAt: item.at,
        durationMs: 50,
        status: 200,
        headers: {},
      },
      payload,
      createHash("sha256").update(payload).digest("hex"),
      Date.parse(item.at),
    );
  }
  for (const store of stores.values()) await store.close();
}

/** The migration that makes the database refuse a neutral code outside the neutral kind and a looser cause map. */
const GUARDS_VERSION = 111;

/**
 * Runs `change` on the schema as it was before the guards, then migrates up again: what they refuse exists only in a
 * database that an older build wrote to before it was migrated.
 */
async function beforeTheGuards(databaseUrl: string, change: () => Promise<void>): Promise<void> {
  const status = await getStatus({ databaseUrl, lockWaitMs: 10_000 });
  const steps = status.filter(
    (row) => row.state === "applied" && row.version >= GUARDS_VERSION,
  ).length;
  await migrateDown({ databaseUrl, steps, lockWaitMs: 10_000 });
  try {
    await change();
  } finally {
    await migrateUp({ databaseUrl, lockWaitMs: 10_000 });
  }
}

describe.skipIf(!available)("signals parse against a throwaway database", () => {
  const name = `gerlines_test_${randomBytes(6).toString("hex")}`;
  const databaseUrl = withDatabase(serverUrl, name);
  let admin: pg.Client;
  let db: Kysely<DB>;
  let root: string;
  const neutralKey = Buffer.from("wp-12.4 integration key, not used elsewhere", "utf8");
  const options = () => ({
    root,
    from: "2026-11-11",
    to: "2026-11-11",
    iris: true,
    fasta: true,
    neutralKey,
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
    root = await mkdtemp(join(tmpdir(), "gerlines-signals-"));
    await record(root);
  });

  afterAll(async () => {
    await db?.destroy();
    await admin?.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(name)} WITH (FORCE)`);
    await admin?.end();
    await rm(root, { recursive: true, force: true });
  });

  it("seeds the cause tables exactly as the code maps causes", async () => {
    const codes = await sql<{
      cause_code: string;
      family: string;
      is_primary: boolean;
      neutral: boolean;
      label_key: string;
    }>`
      SELECT cause_code, family, is_primary, neutral, label_key FROM cause_code ORDER BY cause_code`.execute(
      db,
    );
    expect(codes.rows).toEqual(
      [...CAUSE_CODES]
        .sort((a, b) => (a.code < b.code ? -1 : 1))
        .map((c) => ({
          cause_code: c.code,
          family: c.family,
          is_primary: c.isPrimary,
          neutral: c.neutral,
          label_key: labelKeyOf(c.code),
        })),
    );
    const maps = await sql<{
      scheme: string;
      source_value: string;
      map_version: number;
      cause_code: string | null;
    }>`
      SELECT scheme, source_value, map_version, cause_code FROM cause_map`.execute(db);
    const key = (r: { scheme: string; sourceValue: string }) => `${r.scheme}|${r.sourceValue}`;
    expect(
      maps.rows
        .map((r) => ({
          scheme: r.scheme,
          sourceValue: r.source_value,
          mapVersion: r.map_version,
          causeCode: r.cause_code,
        }))
        .sort((a, b) => key(a).localeCompare(key(b))),
    ).toEqual([...causeMapRows()].sort((a, b) => key(a).localeCompare(key(b))));
  });

  it("holds the parser's persons lists equal to the current cause map of the migrated database, and its rule to the database's", async () => {
    const current = await sql<{
      scheme: string;
      source_value: string;
      neutral: boolean | null;
    }>`
      SELECT m.scheme, m.source_value, c.neutral
        FROM cause_map_current m LEFT JOIN cause_code c ON c.cause_code = m.cause_code`.execute(db);
    const values = (scheme: string, neutral: boolean) =>
      current.rows
        .filter((row) => row.scheme === scheme && (row.neutral ?? false) === neutral)
        .map((row) => row.source_value);
    const numbers = (list: readonly string[]) => list.map(Number).sort((a, b) => a - b);
    expect(numbers(values("iris_code", true))).toEqual([...NEUTRAL_IRIS_CODES]);
    expect(numbers([...values("iris_code", true), ...values("iris_code", false)])).toEqual(
      Array.from({ length: MAPPED_IRIS_CODE_MAX + 1 }, (_, code) => code),
    );
    expect(values("iris_him_category", true).sort()).toEqual([...NEUTRAL_HIM_CATEGORIES].sort());
    expect(values("iris_him_category", false).sort()).toEqual([...HARMLESS_HIM_CATEGORIES].sort());
    expect(
      current.rows.filter((row) => row.scheme === "iris_him_category" && row.neutral === null),
    ).toEqual([]);

    const judged = await sql<{
      kind: string;
      code: number | null;
      category: string | null;
      persons: boolean;
    }>`
      SELECT k AS kind, c AS code, cat AS category, notice_source_persons(k, c, cat) AS persons
        FROM unnest(ARRAY['delay_cause', 'quality', 'him', 'free', 'ibis', 'other_message', 'platform_change']) k,
             (SELECT generate_series(0, 130)::smallint UNION ALL SELECT NULL) AS codes(c),
             unnest(${[null, ...HARMLESS_HIM_CATEGORIES, ...NEUTRAL_HIM_CATEGORIES, "ERFUNDENE_KATEGORIE"]}::text[]) cat`.execute(
      db,
    );
    expect(judged.rows).toHaveLength(7 * 132 * 8);
    expect(judged.rows.filter((row) => noticeSourceInvolvesPersons(row) !== row.persons)).toEqual(
      [],
    );
  });

  it("marks no payload read when the run dies between its rows and the payload log", async () => {
    await expect(
      parseRecordedDays(db, {
        ...options(),
        afterRows: async () => {
          throw new Error("killed between the rows and the payload log");
        },
      }),
    ).rejects.toThrow(/killed between/);
    const counts = await sql<{ notices: number; states: number; payloads: number }>`
      SELECT (SELECT count(*) FROM train_notice)::int AS notices, (SELECT count(*) FROM facility_state)::int AS states,
             (SELECT count(*) FROM signal_payload)::int AS payloads`.execute(db);
    expect(counts.rows[0]).toEqual({ notices: 0, states: 0, payloads: 0 });
  });

  it("parses a recorded day twice into identical rows", async () => {
    const first = await parseRecordedDays(db, options());
    const digests = await fingerprints(db);
    const processed = await sql<{
      at: Date;
    }>`SELECT max(processed_at) AS at FROM signal_payload`.execute(db);
    const second = await parseRecordedDays(db, options());
    expect(second).toEqual(first);
    expect(await fingerprints(db)).toEqual(digests);
    const again = await sql<{
      at: Date;
    }>`SELECT max(processed_at) AS at FROM signal_payload`.execute(db);
    expect(again.rows[0]?.at).toEqual(processed.rows[0]?.at);
    expect(first.refusedByGuard).toEqual({ storedNeutral: 0, leftOut: 0, droppedOnMove: 0 });
    expect(first).toMatchObject({
      payloads: { fchg: 3, plan: 3, fasta: 2 },
      failedPayloads: 0,
      facilityRows: 5,
      equipment: 3,
    });
  });

  it("stores the neutral class without the source code, and the database refuses it otherwise", async () => {
    const neutral = await sql<{ code: number | null; category: string | null; kind: string }>`
      SELECT code, category, kind FROM train_notice WHERE cause_code = ${NEUTRAL_CAUSE}`.execute(
      db,
    );
    expect(neutral.rows).toEqual([{ code: null, category: null, kind: "neutral" }]);
    await expect(
      sql`UPDATE train_notice SET code = 7 WHERE cause_code = ${NEUTRAL_CAUSE}`.execute(db),
    ).rejects.toThrow(/train_notice_neutral_keeps_no_source_value/);
  });

  it("stores a row the database's guard refuses in the neutral class, counts it, and goes on with the run", async () => {
    const [first] = (
      await sql<{ id: string }>`SELECT raw_object_id AS id FROM raw_object LIMIT 1`.execute(db)
    ).rows;
    const hashed = createHmac("sha256", neutralKey).update("invented-message-41").digest("hex");
    const at = Date.parse("2030-01-01T10:00:00Z");
    const invented = (stopKey: string, overrides: Partial<NoticeRow>): NoticeRow => ({
      serviceDate: "2030-01-01",
      stopKey,
      noticeKey: "invented-message-41",
      kind: "delay_cause",
      stationEva: 9900001,
      eva: 9900001,
      trainCategory: "XX",
      trainNumber: "990001",
      trainLine: null,
      trainFilter: null,
      scheduledAt: at,
      code: 43,
      category: null,
      priority: 1,
      validFrom: at,
      validTo: null,
      issuedAt: at,
      causeCode: "operational.preceding_train",
      detail: {},
      firstObservedAt: at,
      lastObservedAt: at + 60_000,
      deletedAt: null,
      withdrawnAt: null,
      messageCount: null,
      hashedKey: null,
      variant: "",
      supersededAt: null,
      firstRawObjectId: first?.id ?? "",
      ...overrides,
    });
    const rows = [
      invented("inv-refused-1", {}),
      invented("inv-refused-2", { code: 67, causeCode: "external.authority", hashedKey: hashed }),
      invented("inv-refused-3", { code: 13, causeCode: "operational.border_control" }),
      invented("inv-refused-4", {
        kind: "him",
        code: null,
        category: "ERFUNDENE_KATEGORIE",
        hashedKey: hashed,
      }),
      invented("inv-refused-5", { code: 4, causeCode: "operational.crew" }),
    ];
    const stored = () =>
      sql<{ stop_key: string; notice_key: string; kind: string; code: number | null }>`
        SELECT stop_key, notice_key, kind, code FROM train_notice
         WHERE service_date = '2030-01-01' ORDER BY stop_key`.execute(db);
    const expected = [
      {
        stop_key: "inv-refused-1",
        notice_key: "invented-message-41",
        kind: "delay_cause",
        code: 43,
      },
      { stop_key: "inv-refused-2", notice_key: hashed, kind: "neutral", code: null },
      { stop_key: "inv-refused-4", notice_key: hashed, kind: "neutral", code: null },
      {
        stop_key: "inv-refused-5",
        notice_key: "invented-message-41",
        kind: "delay_cause",
        code: 4,
      },
    ];
    try {
      for (const run of ["in a transaction", "statement by statement"]) {
        const refusals: GuardRefusals = { storedNeutral: 0, leftOut: 0, droppedOnMove: 0 };
        const written =
          run === "in a transaction"
            ? await db.transaction().execute(async (trx) => {
                const count = await upsertNotices(trx, "db-iris", rows, refusals);
                await sql`SELECT 1 FROM train_notice LIMIT 1`.execute(trx);
                return count;
              })
            : await upsertNotices(db, "db-iris", rows, refusals);
        expect(written, run).toBe(4);
        expect(refusals, run).toEqual({ storedNeutral: 2, leftOut: 1, droppedOnMove: 0 });
        expect((await stored()).rows, run).toEqual(expected);
        const neutral = await sql<Record<string, unknown>>`
          SELECT cause_code, category, priority, valid_from, issued_at, detail, variant FROM train_notice
           WHERE service_date = '2030-01-01' AND kind = 'neutral' LIMIT 1`.execute(db);
        expect(neutral.rows[0], run).toEqual({
          cause_code: NEUTRAL_CAUSE,
          category: null,
          priority: null,
          valid_from: null,
          issued_at: null,
          detail: {},
          variant: "",
        });
      }
    } finally {
      await sql`DELETE FROM train_notice WHERE service_date = '2030-01-01'`.execute(db);
    }
  });

  describe("moving a stored plain id to its keyed hash when the message turns neutral at its stop", () => {
    const plainKey = "invented-message-77";
    const hashed = createHmac("sha256", neutralKey).update(plainKey).digest("hex");
    const at = Date.parse("2030-01-02T10:00:00Z");
    const serviceDate = "2030-01-02";
    const stopKey = "inv-move-1";
    const version = (variant: string, overrides: Partial<NoticeRow>): NoticeRow => ({
      serviceDate,
      stopKey,
      noticeKey: plainKey,
      kind: "delay_cause",
      stationEva: 9900002,
      eva: 9900002,
      trainCategory: "XX",
      trainNumber: "990002",
      trainLine: null,
      trainFilter: null,
      scheduledAt: at,
      code: 43,
      category: null,
      priority: 1,
      validFrom: at,
      validTo: null,
      issuedAt: at,
      causeCode: "operational.preceding_train",
      detail: {},
      firstObservedAt: at,
      lastObservedAt: at + 60_000,
      deletedAt: null,
      withdrawnAt: null,
      messageCount: null,
      hashedKey: null,
      variant,
      supersededAt: null,
      firstRawObjectId: "",
      ...overrides,
    });
    const stored = async (on: Kysely<DB> = db) =>
      (
        await sql<{ notice_key: string; variant: string; kind: string; code: number | null }>`
          SELECT notice_key, variant, kind, code FROM train_notice
           WHERE service_date = ${serviceDate} ORDER BY variant`.execute(on)
      ).rows;
    const storeAsAnOlderBuild = async (rows: NoticeRow[]) => {
      const raw = sql<{ id: string }>`SELECT raw_object_id AS id FROM raw_object LIMIT 1`;
      if ((await raw.execute(db)).rows.length === 0) await parseRecordedDays(db, options());
      const [first] = (await raw.execute(db)).rows;
      const withRaw = rows.map((row) => ({ ...row, firstRawObjectId: first?.id ?? "" }));
      await beforeTheGuards(databaseUrl, async () => {
        await upsertNotices(db, "db-iris", withRaw);
      });
    };
    const VARIANT_A = "aaaaaaaaaaaa";
    const VARIANT_B = "bbbbbbbbbbbb";
    const rewrite = { serviceDate, stopKey, plainKey, hashedKey: hashed };

    it("drops a stored version of any kind whose HIM category the current map does not hold harmless, and moves the rest", async () => {
      await storeAsAnOlderBuild([
        version(VARIANT_A, {}),
        version(VARIANT_B, {
          kind: "other_message",
          code: null,
          category: "ERFUNDENE_KATEGORIE",
          causeCode: null,
          detail: { type: "x" },
        }),
      ]);
      const refusals: GuardRefusals = { storedNeutral: 0, leftOut: 0, droppedOnMove: 0 };
      try {
        await db.transaction().execute(async (trx) => {
          await rewriteNeutralized(trx, "db-iris", [rewrite], refusals);
        });
        expect(await stored()).toEqual([
          { notice_key: hashed, variant: VARIANT_A, kind: "delay_cause", code: 43 },
        ]);
        expect(refusals).toEqual({ storedNeutral: 0, leftOut: 0, droppedOnMove: 0 });
      } finally {
        await sql`DELETE FROM train_notice WHERE service_date = ${serviceDate}`.execute(db);
      }
    });

    it("drops under the keyed hash a stored version of any kind whose HIM category the current map does not hold harmless", async () => {
      await storeAsAnOlderBuild([
        version(VARIANT_A, { noticeKey: hashed }),
        version(VARIANT_B, {
          noticeKey: hashed,
          kind: "other_message",
          code: null,
          category: "ERFUNDENE_KATEGORIE",
          causeCode: null,
          detail: { type: "x" },
        }),
      ]);
      try {
        await dropNeutralVersions(db, "db-iris", [{ serviceDate, stopKey, hashedKey: hashed }]);
        expect(await stored()).toEqual([
          { notice_key: hashed, variant: VARIANT_A, kind: "delay_cause", code: 43 },
        ]);
      } finally {
        await sql`DELETE FROM train_notice WHERE service_date = ${serviceDate}`.execute(db);
      }
    });

    it("drops, counts and goes on past a moved version the database's guard refuses though the parser's lists let it through", async () => {
      await storeAsAnOlderBuild([
        version(VARIANT_A, {}),
        version(VARIANT_B, { code: 4, causeCode: "operational.crew" }),
      ]);
      const stricter = new Error("rolled back on purpose");
      const refusals: GuardRefusals = { storedNeutral: 0, leftOut: 0, droppedOnMove: 0 };
      let inside: Awaited<ReturnType<typeof stored>> = [];
      try {
        await expect(
          db.transaction().execute(async (trx) => {
            await sql`INSERT INTO cause_map (scheme, source_value, map_version, cause_code)
                      SELECT 'iris_code', '4', max(map_version) + 1, ${NEUTRAL_CAUSE} FROM cause_map
                       WHERE scheme = 'iris_code' AND source_value = '4'`.execute(trx);
            await rewriteNeutralized(trx, "db-iris", [rewrite], refusals);
            inside = await stored(trx);
            throw stricter;
          }),
        ).rejects.toBe(stricter);
        expect(inside).toEqual([
          { notice_key: hashed, variant: VARIANT_A, kind: "delay_cause", code: 43 },
        ]);
        expect(refusals).toEqual({ storedNeutral: 0, leftOut: 0, droppedOnMove: 1 });
      } finally {
        await sql`DELETE FROM train_notice WHERE service_date = ${serviceDate}`.execute(db);
      }
    });
  });

  it("leaves the neutral class out of the statistic view and reduces it on the board view", async () => {
    const statistic = await sql<{ n: number; neutral: number }>`
      SELECT count(*)::int AS n, count(*) FILTER (WHERE cause_code = ${NEUTRAL_CAUSE})::int AS neutral
        FROM train_notice_statistic`.execute(db);
    const total = await sql<{ n: number }>`SELECT count(*)::int AS n FROM train_notice`.execute(db);
    expect(statistic.rows[0]).toEqual({ n: (total.rows[0]?.n ?? 0) - 1, neutral: 0 });
    const board = await sql<Record<string, unknown>>`
      SELECT * FROM train_notice_board WHERE neutral`.execute(db);
    expect(board.rows).toHaveLength(1);
    expect(board.rows[0]).toMatchObject({
      cause_code: NEUTRAL_CAUSE,
      stop_key: null,
      notice_key: null,
      kind: null,
      code: null,
      category: null,
      priority: null,
      valid_from: null,
      valid_to: null,
      issued_at: null,
      detail: null,
      train_number: "997467",
      station_eva: 8000105,
    });
    expect(Object.keys(board.rows[0] ?? {})).not.toContain("first_raw_object_id");
  });

  it("keeps one row per change of a lift when a later run reads an answer again", async () => {
    await parseRecordedDays(db, { ...options(), iris: false });
    const rows = await sql<{
      equipment_number: string;
      state: string;
      previous_state: string | null;
    }>`
      SELECT equipment_number::text, state, previous_state FROM facility_state
       ORDER BY equipment_number, observed_at`.execute(db);
    expect(rows.rows).toEqual([
      { equipment_number: "10148561", state: "ACTIVE", previous_state: null },
      { equipment_number: "10148561", state: "INACTIVE", previous_state: "ACTIVE" },
      { equipment_number: "10472095", state: "INACTIVE", previous_state: null },
      { equipment_number: "10472095", state: "INACTIVE", previous_state: "INACTIVE" },
      { equipment_number: "10906606", state: "ACTIVE", previous_state: null },
    ]);
  });

  it("lets a later partial run keep the earliest sighting and the newest attributes", async () => {
    const before = await fingerprints(db);
    const book = new NoticeBook({ neutralKey });
    const file = "iris-fchg-8000105-20261111T070004Z.xml";
    const at = Date.parse("2026-11-11T07:00:04.697Z");
    const stops = parseIrisTimetable(await readFile(new URL(file, FIXTURES)), 8000105, at).stops;
    const rawObjectId = (
      await sql<{
        id: string;
      }>`SELECT raw_object_id::text AS id FROM raw_object WHERE observed_at = ${new Date(at)}`.execute(
        db,
      )
    ).rows[0]?.id as string;
    book.add("fchg", stops, 8000105, at, rawObjectId);
    await upsertNotices(
      db,
      "db-iris",
      [...book.rows()].filter((row) => row.kind !== "platform_change"),
    );
    expect((await fingerprints(db)).trainNotice).toBe(before.trainNotice);
  });

  it("keeps known labels and planned times when a later run has no plan", async () => {
    const before = await fingerprints(db);
    const book = new NoticeBook({ neutralKey });
    for (const [file, iso] of [
      ["iris-fchg-8000105-20261111T070004Z.xml", "2026-11-11T07:00:04.697Z"],
      ["iris-fchg-8000105-20261111T070304Z.xml", "2026-11-11T07:03:04.836Z"],
    ] as const) {
      const at = Date.parse(iso);
      const stops = parseIrisTimetable(await readFile(new URL(file, FIXTURES)), 8000105, at).stops;
      const raw = await sql<{ id: string }>`
        SELECT raw_object_id::text AS id FROM raw_object WHERE observed_at = ${new Date(at)}`.execute(
        db,
      );
      book.add("fchg", stops, 8000105, at, raw.rows[0]?.id as string);
    }
    const rows = [...book.rows()];
    expect(rows.find((row) => row.kind === "cancelled")).toMatchObject({
      trainNumber: null,
      scheduledAt: null,
    });
    await upsertNotices(db, "db-iris", rows);
    expect((await fingerprints(db)).trainNotice).toBe(before.trainNotice);
    const stored = await sql<{ train_number: string | null }>`
      SELECT train_number FROM train_notice WHERE kind = 'cancelled'`.execute(db);
    expect(stored.rows).toEqual([{ train_number: "48331" }]);
  });

  it("reports totals by kind and cause only, never by place", async () => {
    const report = await signalsReport(
      db,
      new Date("2026-11-11T00:00:00Z"),
      new Date("2026-11-12T00:00:00Z"),
    );
    expect(report.noticesByKind).toMatchObject({
      delay_cause: 1,
      neutral: 1,
      him: 2,
      quality: 1,
      cancelled: 1,
    });
    expect(report.delayCausesByCause).toMatchObject({ [NEUTRAL_CAUSE]: 1 });
    expect(report.facility).toMatchObject({ equipment: 3, rows: 5, changes: 2, stateChanges: 1 });
    expect(JSON.stringify(report)).not.toMatch(/station|eva|stop_key|8000105/i);
  });

  it("parses no IRIS answer without the key and marks none read, but parses lift states alone", async () => {
    const before = await fingerprints(db);
    const read = sql<{ n: number }>`SELECT count(*)::int AS n FROM signal_payload`;
    const payloads = (await read.execute(db)).rows[0]?.n;
    await sql`DELETE FROM signal_payload`.execute(db);
    await expect(parseRecordedDays(db, { ...options(), neutralKey: null })).rejects.toThrow(
      /SIGNALS_NOTICE_KEY is not set/,
    );
    expect((await read.execute(db)).rows[0]?.n).toBe(0);
    const lifts = await parseRecordedDays(db, { ...options(), iris: false, neutralKey: null });
    expect(lifts.payloads).toEqual({ fasta: 2 });
    expect((await read.execute(db)).rows[0]?.n).toBe(2);
    await parseRecordedDays(db, options());
    expect((await read.execute(db)).rows[0]?.n).toBe(payloads);
    expect((await fingerprints(db)).trainNotice).toBe(before.trainNotice);
  });

  it("parses again into compressed chunks and restores a label nulled there", async () => {
    const fresh = await fingerprints(db);
    await sql`SELECT compress_chunk(c, if_not_compressed => true) FROM show_chunks('train_notice') c`.execute(
      db,
    );
    const compressed = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM timescaledb_information.chunks
       WHERE hypertable_name = 'train_notice' AND is_compressed`.execute(db);
    expect(compressed.rows[0]?.n).toBeGreaterThan(0);
    const nulled = await sql`UPDATE train_notice SET train_number = NULL, train_category = NULL
       WHERE kind = 'cancelled'`.execute(db);
    expect(Number(nulled.numAffectedRows)).toBe(1);
    expect((await fingerprints(db)).trainNotice).not.toBe(fresh.trainNotice);
    await parseRecordedDays(db, options());
    expect(await fingerprints(db)).toEqual(fresh);
  });

  it("refuses to write notices into a database whose cause map differs from its own, and parses lift states alone", async () => {
    const before = (await fingerprints(db)).trainNotice;
    await beforeTheGuards(databaseUrl, async () => {
      for (const change of [
        sql`INSERT INTO cause_map (scheme, source_value, map_version, cause_code)
            VALUES ('iris_code', '67', 3, 'external.authority')`,
        sql`DELETE FROM cause_map WHERE scheme = 'iris_code' AND source_value = '13' AND map_version = 2`,
      ]) {
        await change.execute(db);
        try {
          await expect(parseRecordedDays(db, options())).rejects.toThrow(
            /cause map of this database/,
          );
          expect((await fingerprints(db)).trainNotice).toBe(before);
          await expect(parseRecordedDays(db, { ...options(), iris: false })).resolves.toBeDefined();
        } finally {
          await sql`DELETE FROM cause_map WHERE map_version = 3`.execute(db);
          await sql`INSERT INTO cause_map (scheme, source_value, map_version, cause_code)
                    VALUES ('iris_code', '13', 2, 'external.emergency') ON CONFLICT DO NOTHING`.execute(
            db,
          );
        }
      }
    });
    await expect(parseRecordedDays(db, options())).resolves.toBeDefined();
  });

  it("is refused by the database itself when a map row is loosened or removed by hand, and refuses a map the database let get stricter", async () => {
    const before = (await fingerprints(db)).trainNotice;
    await expect(
      sql`INSERT INTO cause_map (scheme, source_value, map_version, cause_code)
          VALUES ('iris_code', '67', 3, 'external.authority')`.execute(db),
    ).rejects.toThrow(/stays in it in every later version/);
    await expect(
      sql`DELETE FROM cause_map WHERE scheme = 'iris_code' AND source_value = '13' AND map_version = 2`.execute(
        db,
      ),
    ).rejects.toThrow(/never changed or removed/);
    await expect(parseRecordedDays(db, options())).resolves.toBeDefined();
    await sql`INSERT INTO cause_map (scheme, source_value, map_version, cause_code)
              VALUES ('iris_code', '98', 2, 'external.emergency')`.execute(db);
    try {
      await expect(parseRecordedDays(db, options())).rejects.toThrow(/cause map of this database/);
      expect((await fingerprints(db)).trainNotice).toBe(before);
    } finally {
      await beforeTheGuards(databaseUrl, async () => {
        await sql`DELETE FROM cause_map WHERE scheme = 'iris_code' AND source_value = '98'
                   AND map_version = 2`.execute(db);
      });
    }
    await expect(parseRecordedDays(db, options())).resolves.toBeDefined();
  });

  it("checks the cause map again under a share lock in the write, so a map changed after the first check refuses it", async () => {
    const before = (await fingerprints(db)).trainNotice;
    const payloads = sql<{ n: number }>`SELECT count(*)::int AS n FROM signal_payload`;
    const read = (await payloads.execute(db)).rows[0]?.n;
    await beforeTheGuards(databaseUrl, async () => {
      try {
        await expect(
          parseRecordedDays(db, {
            ...options(),
            beforeWrite: async () => {
              await sql`INSERT INTO cause_map (scheme, source_value, map_version, cause_code)
                        VALUES ('iris_code', '67', 3, 'external.authority')`.execute(db);
            },
          }),
        ).rejects.toThrow(/cause map of this database/);
        expect((await fingerprints(db)).trainNotice).toBe(before);
        expect((await payloads.execute(db)).rows[0]?.n).toBe(read);
      } finally {
        await sql`DELETE FROM cause_map WHERE map_version = 3`.execute(db);
      }
    });
  });

  it("remembers the key of its neutral notices and refuses a run with another one", async () => {
    const before = await fingerprints(db);
    const stored = await sql<{
      fingerprint: string;
    }>`SELECT fingerprint FROM signal_notice_key`.execute(db);
    expect(stored.rows).toEqual([{ fingerprint: keyFingerprint(neutralKey) }]);
    expect(stored.rows[0]?.fingerprint).not.toContain(neutralKey.toString("hex"));
    const other = Buffer.from("another key of at least thirty-two characters", "utf8");
    await expect(parseRecordedDays(db, { ...options(), neutralKey: other })).rejects.toThrow(
      /written with another SIGNALS_NOTICE_KEY.*empty train_notice, signal_payload and signal_notice_key/s,
    );
    expect(await fingerprints(db)).toEqual(before);
    await parseRecordedDays(db, { ...options(), iris: false, neutralKey: other });
    expect(await fingerprints(db)).toEqual(before);
  });
});

/** The two Frankfurt answers of 07:00 and 07:03, recorded on either side of midnight. */
const ACROSS_MIDNIGHT: typeof RECORDED = RECORDED.filter((item) =>
  /T070[03]04Z/.test(item.file),
).map((item) => ({
  ...item,
  at: item.file.includes("T070004Z") ? "2026-11-11T23:59:04.697Z" : "2026-11-12T00:02:04.836Z",
}));

describe.skipIf(!available)("a withdrawal that spans two runs", () => {
  const names = ["split", "whole"].map(
    (label) => `gerlines_test_${label}_${randomBytes(4).toString("hex")}`,
  );
  let admin: pg.Client;
  const dbs: Kysely<DB>[] = [];
  let root: string;
  const neutralKey = Buffer.from("wp-12.4 integration key, not used elsewhere", "utf8");
  const run = (db: Kysely<DB>, from: string, to: string) =>
    parseRecordedDays(db, { root, from, to, iris: true, fasta: false, neutralKey });

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: serverUrl });
    await admin.connect();
    for (const name of names) {
      await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(name)} TEMPLATE template0`);
      const databaseUrl = withDatabase(serverUrl, name);
      await migrateUp({ databaseUrl, lockWaitMs: 10_000 });
      dbs.push(
        createDatabase({
          databaseUrl,
          applicationName: "gerlines-signals-test",
          maxConnections: 2,
        }),
      );
    }
    root = await mkdtemp(join(tmpdir(), "gerlines-signals-midnight-"));
    await record(root, ACROSS_MIDNIGHT);
  });

  afterAll(async () => {
    for (const db of dbs) await db.destroy();
    for (const name of names) {
      await admin?.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(name)} WITH (FORCE)`);
    }
    await admin?.end();
    await rm(root, { recursive: true, force: true });
  });

  it("closes in the second run a change the first run left open, as one run over both days does", async () => {
    const [split, whole] = dbs as [Kysely<DB>, Kysely<DB>];
    await run(split, "2026-11-11", "2026-11-11");
    const second = await run(split, "2026-11-12", "2026-11-12");
    await run(whole, "2026-11-11", "2026-11-12");
    expect(second.closedFromEarlierRuns).toBe(1);
    const platform = sql<{ withdrawn_at: Date | null }>`
      SELECT withdrawn_at FROM train_notice WHERE notice_key = 'platform:departure:1'`;
    expect((await platform.execute(split)).rows).toEqual([
      { withdrawn_at: new Date("2026-11-12T00:02:04.836Z") },
    ]);
    expect((await fingerprints(split)).trainNotice).toBe((await fingerprints(whole)).trainNotice);
    await run(split, "2026-11-12", "2026-11-12");
    expect((await fingerprints(split)).trainNotice).toBe((await fingerprints(whole)).trainNotice);
  });
});

/**
 * Two answers either side of midnight with one message at each of two stops: at stop A code 43 then 7, at stop B 7
 * then 43 (the two orders of a person-related code). The answers are built here; their shape is the recorded one.
 */
function turningAnswer(codes: readonly [number, number]): Buffer {
  const stop = (id: string, code: number, message: string) =>
    `<s id="${id}" eva="8000105"><ar ct="2611110704"><m id="${message}" t="d" c="${code}" ts="2611110650" ts-tts="26-11-11 06:50:00.000"/></ar></s>`;
  return Buffer.from(
    `<timetable station="Frankfurt(Main)Hbf" eva="8000105">${stop(TURN_A, codes[0], MESSAGE_A)}${stop(TURN_B, codes[1], MESSAGE_B)}</timetable>`,
  );
}
const TURN_A = "9999000000000000103-2611112301-3";
const TURN_B = "9999000000000000104-2611112301-4";
const MESSAGE_A = "invented-message-905";
const MESSAGE_B = "invented-message-906";

const TURNING: typeof RECORDED = [
  ["2026-11-11T23:59:04.000Z", turningAnswer([43, 7])],
  ["2026-11-12T00:02:04.000Z", turningAnswer([7, 43])],
].map(([at, payload]) => ({
  source: "db-iris-fchg-8000105",
  period: "hour" as SegmentPeriod,
  file: `turning-${at}.xml`,
  at: at as string,
  url: "https://apis.deutschebahn.com/db-api-marketplace/apis/timetables/v1/fchg/8000105",
  payload: payload as Buffer,
}));

describe.skipIf(!available)("a message that turns neutral or leaves the neutral class", () => {
  const names = ["split", "whole"].map(
    (label) => `gerlines_test_turn_${label}_${randomBytes(4).toString("hex")}`,
  );
  let admin: pg.Client;
  const dbs: Kysely<DB>[] = [];
  let root: string;
  const neutralKey = Buffer.from("wp-12.4 integration key, not used elsewhere", "utf8");
  const run = (db: Kysely<DB>, from: string, to: string) =>
    parseRecordedDays(db, { root, from, to, iris: true, fasta: false, neutralKey });

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: serverUrl });
    await admin.connect();
    for (const name of names) {
      await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(name)} TEMPLATE template0`);
      const databaseUrl = withDatabase(serverUrl, name);
      await migrateUp({ databaseUrl, lockWaitMs: 10_000 });
      dbs.push(
        createDatabase({
          databaseUrl,
          applicationName: "gerlines-signals-test",
          maxConnections: 2,
        }),
      );
    }
    root = await mkdtemp(join(tmpdir(), "gerlines-signals-turning-"));
    await record(root, TURNING);
  });

  afterAll(async () => {
    for (const db of dbs) await db.destroy();
    for (const name of names) {
      await admin?.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(name)} WITH (FORCE)`);
    }
    await admin?.end();
    await rm(root, { recursive: true, force: true });
  });

  it("rewrites a stored plain id when its message turns neutral and keeps the hash when it leaves", async () => {
    const [split, whole] = dbs as [Kysely<DB>, Kysely<DB>];
    await run(split, "2026-11-11", "2026-11-11");
    const plain = sql<{ n: number }>`
      SELECT count(*)::int AS n FROM train_notice WHERE notice_key IN (${MESSAGE_A}, ${MESSAGE_B})`;
    expect((await plain.execute(split)).rows[0]?.n).toBe(1);
    await sql`SELECT compress_chunk(c, if_not_compressed => true) FROM show_chunks('train_notice') c`.execute(
      split,
    );
    await run(split, "2026-11-12", "2026-11-12");
    await run(whole, "2026-11-11", "2026-11-12");
    for (const db of [split, whole]) {
      expect((await plain.execute(db)).rows[0]?.n).toBe(0);
      const rows = await sql<{
        stop_key: string;
        notice_key: string;
        kind: string;
        code: number | null;
      }>`
        SELECT stop_key, notice_key, kind, code FROM train_notice ORDER BY stop_key, first_observed_at`.execute(
        db,
      );
      const hash = (id: string) => createHmac("sha256", neutralKey).update(id).digest("hex");
      expect(rows.rows).toEqual([
        { stop_key: TURN_A, notice_key: hash(MESSAGE_A), kind: "delay_cause", code: 43 },
        { stop_key: TURN_A, notice_key: hash(MESSAGE_A), kind: "neutral", code: null },
        { stop_key: TURN_B, notice_key: hash(MESSAGE_B), kind: "neutral", code: null },
        { stop_key: TURN_B, notice_key: hash(MESSAGE_B), kind: "delay_cause", code: 43 },
      ]);
    }
    expect((await fingerprints(split)).trainNotice).toBe((await fingerprints(whole)).trainNotice);
  });
});

/**
 * Three invented trains at Frankfurt(Main)Hbf (trip ids, times and message ids are invented; the shape is the recorded
 * one): message P carries code 43, then the official measure 67, then 43 again; message Q carries the passport and
 * customs check 13 throughout; message R carries code 2, then 67, then 43, so map version 1 stored its 67 version
 * under the keyed hash. Map version 1 called 13 and 67 harmless causes; version 2 calls them neutral (D-103).
 */
const POLICE_P = "-9999000000000000105-2611130801-3";
const POLICE_Q = "-9999000000000000106-2611130802-4";
const POLICE_R = "-9999000000000000107-2611130803-5";
const MESSAGE_P = "invented-message-907";
const MESSAGE_Q = "invented-message-908";
const MESSAGE_R = "invented-message-909";

function policeAnswer(codeP: number, codeR: number): Buffer {
  const stop = (id: string, code: number, message: string) =>
    `<s id="${id}" eva="8000105"><ar ct="2611130815"><m id="${message}" t="d" c="${code}" ts="2611130805" ts-tts="26-11-13 08:05:00.000"/></ar></s>`;
  return Buffer.from(
    `<timetable station="Frankfurt(Main)Hbf" eva="8000105">${stop(POLICE_P, codeP, MESSAGE_P)}${stop(POLICE_Q, 13, MESSAGE_Q)}${stop(POLICE_R, codeR, MESSAGE_R)}</timetable>`,
  );
}

const POLICE_TIMES = [
  "2026-11-13T08:06:04.000Z",
  "2026-11-13T08:09:04.000Z",
  "2026-11-13T08:12:04.000Z",
] as const;
const POLICE_CODES = [43, 67, 43] as const;
const POLICE_CODES_R = [2, 67, 43] as const;

const POLICE: typeof RECORDED = POLICE_TIMES.map((at, index) => ({
  source: "db-iris-fchg-8000105",
  period: "hour" as SegmentPeriod,
  file: `police-${at}.xml`,
  at,
  url: "https://apis.deutschebahn.com/db-api-marketplace/apis/timetables/v1/fchg/8000105",
  payload: policeAnswer(POLICE_CODES[index] as number, POLICE_CODES_R[index] as number),
}));

/** The version key the parser gives a message (`variantOf` in iris-notices.ts) without validity or category. */
const variantOfCode = (code: number): string =>
  createHash("sha256")
    .update(JSON.stringify([code, null, null, null]))
    .digest("hex")
    .slice(0, 12);

describe.skipIf(!available)(
  "a database an older parser filled while IRIS 13 and 67 were harmless causes (D-103)",
  () => {
    const names = ["older", "fresh"].map(
      (label) => `gerlines_test_police_${label}_${randomBytes(4).toString("hex")}`,
    );
    let admin: pg.Client;
    const dbs: Kysely<DB>[] = [];
    let root: string;
    const neutralKey = Buffer.from("0123456789abcdef0123456789abcdef", "utf8");
    const run = (db: Kysely<DB>) =>
      parseRecordedDays(db, {
        root,
        from: "2026-11-13",
        to: "2026-11-13",
        iris: true,
        fasta: false,
        neutralKey,
      });
    const hash = (id: string) => createHmac("sha256", neutralKey).update(id).digest("hex");

    /** Replaces every notice with the rows the parser stored under map version 1, at the same sightings. */
    async function asStoredUnderVersion1(db: Kysely<DB>, refusals?: GuardRefusals): Promise<void> {
      const raw = await sql<{ id: string; at: Date }>`
        SELECT raw_object_id AS id, observed_at AS at FROM raw_object
         WHERE source_id = 'db-iris-fchg-8000105' ORDER BY observed_at`.execute(db);
      const [t0, t1, t2] = raw.rows;
      if (!t0 || !t1 || !t2) throw new Error("three recorded answers expected");
      await sql`DELETE FROM train_notice`.execute(db);
      const row = (
        stopKey: string,
        noticeKey: string,
        code: number,
        causeCode: string,
        first: { id: string; at: Date },
        last: Date,
        supersededAt: Date | null,
      ) => ({
        serviceDate: "2026-11-13",
        stopKey,
        noticeKey,
        kind: "delay_cause" as NoticeRow["kind"],
        stationEva: 8000105,
        eva: 8000105,
        trainCategory: null,
        trainNumber: null,
        trainLine: null,
        trainFilter: null,
        scheduledAt: null,
        code,
        category: null,
        priority: null,
        validFrom: null,
        validTo: null,
        issuedAt: Date.parse("2026-11-13T07:05:00Z"),
        causeCode,
        detail: {},
        firstObservedAt: first.at.getTime(),
        lastObservedAt: last.getTime(),
        deletedAt: null,
        withdrawnAt: null,
        messageCount: null,
        hashedKey: null,
        variant: variantOfCode(code),
        supersededAt: supersededAt?.getTime() ?? null,
        firstRawObjectId: first.id,
      });
      const neutralR = {
        ...row(POLICE_R, hash(MESSAGE_R), 2, NEUTRAL_CAUSE, t0, t0.at, t1.at),
        kind: "neutral" as NoticeRow["kind"],
        code: null,
        issuedAt: null,
        variant: "",
      };
      await upsertNotices(
        db,
        "db-iris",
        [
          row(POLICE_P, MESSAGE_P, 43, "operational.preceding_train", t0, t2.at, null),
          row(POLICE_P, MESSAGE_P, 67, "external.authority", t1, t1.at, t2.at),
          row(POLICE_Q, MESSAGE_Q, 13, "operational.border_control", t0, t2.at, null),
          neutralR,
          row(POLICE_R, hash(MESSAGE_R), 67, "external.authority", t1, t1.at, t2.at),
          row(POLICE_R, hash(MESSAGE_R), 43, "operational.preceding_train", t2, t2.at, null),
        ],
        refusals,
      );
    }

    beforeAll(async () => {
      admin = new pg.Client({ connectionString: serverUrl });
      await admin.connect();
      for (const name of names) {
        await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(name)} TEMPLATE template0`);
        const databaseUrl = withDatabase(serverUrl, name);
        await migrateUp({ databaseUrl, lockWaitMs: 10_000 });
        dbs.push(
          createDatabase({
            databaseUrl,
            applicationName: "gerlines-signals-test",
            maxConnections: 2,
          }),
        );
      }
      root = await mkdtemp(join(tmpdir(), "gerlines-signals-police-"));
      await record(root, POLICE);
      const [older] = dbs as [Kysely<DB>];
      await run(older);
      const refusals: GuardRefusals = { storedNeutral: 0, leftOut: 0, droppedOnMove: 0 };
      await asStoredUnderVersion1(older, refusals);
      expect(refusals).toEqual({ storedNeutral: 0, leftOut: 3, droppedOnMove: 0 });
      const kept = await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM train_notice WHERE code IN (13, 67)`.execute(older);
      expect(kept.rows[0]?.n).toBe(0);
      await beforeTheGuards(withDatabase(serverUrl, names[0] ?? ""), () =>
        asStoredUnderVersion1(older),
      );
    });

    afterAll(async () => {
      for (const db of dbs) await db.destroy();
      for (const name of names) {
        await admin?.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(name)} WITH (FORCE)`);
      }
      await admin?.end();
      await rm(root, { recursive: true, force: true });
    });

    it("holds the stored rows of 13 and 67 to the neutral class in both views before the days are parsed again", async () => {
      const [older] = dbs as [Kysely<DB>];
      const board = await sql<Record<string, unknown>>`
        SELECT * FROM train_notice_board ORDER BY first_observed_at, neutral`.execute(older);
      const neutralRow = {
        neutral: true,
        cause_code: NEUTRAL_CAUSE,
        stop_key: null,
        notice_key: null,
        kind: null,
        code: null,
        category: null,
        priority: null,
        valid_from: null,
        valid_to: null,
        issued_at: null,
        detail: null,
        message_count: null,
        variant: "",
      };
      expect(board.rows).toHaveLength(6);
      expect(board.rows.filter((row) => row.neutral)).toEqual(
        Array.from({ length: 4 }, () => expect.objectContaining(neutralRow)),
      );
      expect(board.rows.filter((row) => !row.neutral)).toEqual([
        expect.objectContaining({ code: 43, notice_key: MESSAGE_P, kind: "delay_cause" }),
        expect.objectContaining({ code: 43, notice_key: hash(MESSAGE_R), kind: "delay_cause" }),
      ]);
      expect(JSON.stringify(board.rows)).not.toMatch(
        new RegExp(
          `${MESSAGE_Q}|${variantOfCode(13)}|${variantOfCode(67)}|border_control|authority`,
        ),
      );
      const statistic = await sql<{ code: number | null }>`
        SELECT code FROM train_notice_statistic ORDER BY code`.execute(older);
      expect(statistic.rows).toEqual([]);
    });

    it("leaves no code, version or plain id of 13 and 67 once the day is parsed again, as a fresh database holds it", async () => {
      const [older, fresh] = dbs as [Kysely<DB>, Kysely<DB>];
      await run(older);
      await run(fresh);
      const police = sql<{ n: number }>`
        SELECT count(*)::int AS n FROM train_notice
         WHERE code IN (13, 67) OR notice_key IN (${MESSAGE_P}, ${MESSAGE_Q}, ${MESSAGE_R})
            OR variant IN (${variantOfCode(13)}, ${variantOfCode(67)})
            OR cause_code IN ('external.authority', 'operational.border_control')`;
      for (const db of [older, fresh]) {
        expect((await police.execute(db)).rows[0]?.n).toBe(0);
        const rows = await sql<{
          stop_key: string;
          notice_key: string;
          kind: string;
          code: number | null;
          variant: string;
        }>`
          SELECT stop_key, notice_key, kind, code, variant FROM train_notice
           ORDER BY stop_key, first_observed_at`.execute(db);
        expect(rows.rows).toEqual([
          {
            stop_key: POLICE_P,
            notice_key: hash(MESSAGE_P),
            kind: "delay_cause",
            code: 43,
            variant: variantOfCode(43),
          },
          {
            stop_key: POLICE_P,
            notice_key: hash(MESSAGE_P),
            kind: "neutral",
            code: null,
            variant: "",
          },
          {
            stop_key: POLICE_Q,
            notice_key: hash(MESSAGE_Q),
            kind: "neutral",
            code: null,
            variant: "",
          },
          {
            stop_key: POLICE_R,
            notice_key: hash(MESSAGE_R),
            kind: "neutral",
            code: null,
            variant: "",
          },
          {
            stop_key: POLICE_R,
            notice_key: hash(MESSAGE_R),
            kind: "delay_cause",
            code: 43,
            variant: variantOfCode(43),
          },
        ]);
      }
      expect((await fingerprints(older)).trainNotice).toBe((await fingerprints(fresh)).trainNotice);
    });
  },
);
