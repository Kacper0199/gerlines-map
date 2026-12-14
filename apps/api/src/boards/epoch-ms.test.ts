import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  sql,
} from "kysely";
import { describe, expect, it } from "vitest";
import { epochMs } from "./epoch-ms.ts";

const db = new Kysely<Record<string, never>>({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (kysely) => new PostgresIntrospector(kysely),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  },
});

describe("epochMs", () => {
  it("reads a qualified column as float8 milliseconds", () => {
    const query = sql`SELECT ${epochMs("f.observed_at")} AS observed`.compile(db);
    expect(query.sql).toBe(
      `SELECT (extract(epoch FROM "f"."observed_at") * 1000)::float8 AS observed`,
    );
    expect(query.parameters).toEqual([]);
  });

  it("quotes a bare column as an identifier, never as a parameter", () => {
    const query = sql`SELECT ${epochMs("last_observed_at")}`.compile(db);
    expect(query.sql).toBe(`SELECT (extract(epoch FROM "last_observed_at") * 1000)::float8`);
  });
});
