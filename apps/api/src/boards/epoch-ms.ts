import { sql } from "kysely";

/** A timestamp column as milliseconds since the epoch, a float8 so the driver hands back a number. */
export const epochMs = (column: string) =>
  sql`(extract(epoch FROM ${sql.ref(column)}) * 1000)::float8`;
