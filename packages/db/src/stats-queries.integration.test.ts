import { sql } from "kysely";
import { afterAll, describe, expect, it } from "vitest";
import { createDatabase } from "./client.ts";
import { redactDatabaseUrl, resolveDatabaseUrl } from "./config.ts";
import { probeDatabase } from "./probe.ts";
import { departedBefore } from "./stats-queries.ts";

const serverUrl = resolveDatabaseUrl(process.env);
const required =
  process.env.GERLINES_DB_TESTS === "required" || ["1", "true"].includes(process.env.CI ?? "");
const reachable = await probeDatabase(serverUrl);
if (!reachable && required) {
  throw new Error(
    `database ${redactDatabaseUrl(serverUrl)} is not reachable and database tests are required`,
  );
}
const suiteName = reachable
  ? "the departure bounds of a rollup cut at an hour"
  : `the departure bounds of a rollup cut at an hour (skipped: no database at ${redactDatabaseUrl(serverUrl)}, run pnpm infra:up)`;

/** The Berlin clock changes of 2026 and an ordinary day; the cut days run from the day before to the day after. */
const DAYS = ["2026-03-29", "2026-10-25", "2026-11-13"] as const;

function shifted(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

describe.skipIf(!reachable)(suiteName, () => {
  const db = createDatabase({ databaseUrl: serverUrl, applicationName: "gerlines-db-test" });

  afterAll(async () => {
    await db.destroy();
  });

  it("keeps the same stops as the planned date and hour of each stop, every ten minutes around a clock change", async () => {
    let compared = 0;
    let differing = 0;
    for (const day of DAYS) {
      for (const offset of [-1, 0, 1]) {
        for (let hour = 0; hour < 24; hour += 1) {
          const before = { day: shifted(day, offset), hour };
          const result = await sql<{ compared: string; differing: string }>`
            WITH bound AS (SELECT ${departedBefore(before)} AS until)
            SELECT count(*) AS compared,
                   count(*) FILTER (WHERE planned IS DISTINCT FROM departed) AS differing
              FROM (
                SELECT (timezone('Europe/Berlin', o)::date
                          + (h < extract(hour FROM timezone('Europe/Berlin', o)))::int, h)
                         < (${before.day}::date, ${before.hour}::int) AS planned,
                       o < bound.until[h + 1] AS departed
                  FROM bound,
                       generate_series(${`${shifted(day, -2)}T00:00:00Z`}::timestamptz,
                                       ${`${shifted(day, 1)}T00:00:00Z`}::timestamptz,
                                       INTERVAL '10 minutes') o,
                       generate_series(0, 23) h
              ) t`.execute(db);
          compared += Number(result.rows[0]?.compared);
          differing += Number(result.rows[0]?.differing);
        }
      }
    }
    expect(compared).toBe(DAYS.length * 3 * 24 * 433 * 24);
    expect(differing).toBe(0);
  }, 120_000);
});
