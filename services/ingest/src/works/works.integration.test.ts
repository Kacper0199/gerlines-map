import { randomBytes } from "node:crypto";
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
import { locateSections, writeReading } from "./store.ts";

const serverUrl = resolveDatabaseUrl(process.env);
const required =
  process.env.GERLINES_DB_TESTS === "required" || ["1", "true"].includes(process.env.CI ?? "");
const KEY = Buffer.from("a made-up notice key for these tests only");
const SOURCE = "strecken-info-disruptions";

async function reachable(): Promise<boolean> {
  const client = new pg.Client({ connectionString: serverUrl, connectionTimeoutMillis: 3_000 });
  try {
    await client.connect();
    return true;
  } catch (error) {
    if (["ECONNREFUSED", "ETIMEDOUT"].includes((error as { code?: string }).code ?? "")) {
      return false;
    }
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const available = await reachable();
if (!available && required) {
  throw new Error(`database ${redactDatabaseUrl(serverUrl)} is not reachable`);
}

const disruption = (key: string, subcause: string, text = "") => ({
  key,
  cause: subcause === "Personenunfall" ? "Gefährliches Ereignis" : "Störung am Fahrweg",
  subcause,
  text,
  wirkungenMitVerkehrsarten: [{ wirkung: "UMLEITUNG" }],
  gleisEinschraenkung: "LEICHT",
  zeitraum: { beginn: "2026-01-01T10:00:00", ende: "2026-01-02T10:00:00" },
  abschnitte: [],
  koordinaten: [{ x: 1_000_000, y: 6_600_000 }],
});

describe.skipIf(!available)("track notices in a database", () => {
  const name = `gerlines_test_${randomBytes(6).toString("hex")}`;
  const databaseUrl = withDatabase(serverUrl, name);
  let db: Kysely<DB>;

  const onServer = async (statement: string) => {
    const client = new pg.Client({ connectionString: withDatabase(serverUrl, "postgres") });
    await client.connect();
    try {
      await client.query(statement);
    } finally {
      await client.end();
    }
  };
  const read = (minute: string, records: unknown[], key = KEY) =>
    writeReading(
      db,
      {
        source: SOURCE,
        observedAt: `2026-01-01T12:${minute}:00.000Z`,
        payload: Buffer.from(JSON.stringify(records)),
      },
      key,
    );
  const shown = async () => {
    const { rows } = await sql<{ minute: string; term: string }>`
      SELECT to_char(observed_at AT TIME ZONE 'UTC', 'MI') AS minute, term
        FROM track_notice_shown ORDER BY 1, 2`.execute(db);
    return rows.map((row) => `${row.minute} ${row.term}`);
  };

  beforeAll(async () => {
    await onServer(`CREATE DATABASE ${name} TEMPLATE template0`);
    await migrateUp({ databaseUrl });
    db = createDatabase({ databaseUrl, applicationName: "works-test", maxConnections: 2 });
  });
  afterAll(async () => {
    await db?.destroy();
    await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  });

  it("stores an answer once however often it is read", async () => {
    const records = [disruption("SYN_1", "Weichenstörung"), disruption("SYN_2", "Schienenbruch")];
    expect(await read("00", records)).toEqual({ kept: 2, withheld: 0, unreadable: 0 });
    await read("00", records);
    expect(await shown()).toEqual(["00 Schienenbruch", "00 Weichenstörung"]);
  });

  it("hides every version of a message once one version may involve persons", async () => {
    await read("10", [disruption("SYN_1", "Personenunfall"), disruption("SYN_2", "Schienenbruch")]);
    expect(await shown()).toEqual(["00 Schienenbruch", "10 Schienenbruch"]);
    await read("20", [disruption("SYN_1", "Weichenstörung")]);
    expect(await shown()).toEqual(["00 Schienenbruch", "10 Schienenbruch"]);
  });

  it("keeps neither the id nor the text of any message", async () => {
    await read("30", [disruption("SYN_3", "Weichenstörung", "Ein erfundener freier Text")]);
    const { rows } = await sql<{ all: string }>`
      SELECT (SELECT string_agg(n::text, ' ') FROM track_notice n)
             || (SELECT string_agg(w::text, ' ') FROM track_withheld w) AS all`.execute(db);
    expect(rows[0]?.all).not.toMatch(/SYN_|erfundener|Personenunfall/);
  });

  it("refuses another notice key, under which a withheld message would come back", async () => {
    await expect(read("40", [], Buffer.from("another made-up key for this test"))).rejects.toThrow(
      "another SIGNALS_NOTICE_KEY",
    );
  });

  it("runs the section pass on a database without shapes", async () => {
    expect(await locateSections(db)).toEqual({ pairs: 0, located: 0 });
  });
});
