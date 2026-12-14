import { isAbsolute, join } from "node:path";
import { parseArgs } from "node:util";
import { createDatabase, resolveDatabaseUrl } from "@gerlines/db";
import { sql } from "kysely";
import { errorMessage } from "../log.ts";
import { SITE_LIST_PATH, totalSites } from "./observations.ts";
import { servingSites, siteList, writeSiteList } from "./site-list.ts";

const USAGE = `usage: node src/hazards/cli.ts observation-sites --feed-version <id> --seed-dir <absolute folder>

Writes <seed-dir>/${SITE_LIST_PATH}: the DWD 10-minute sites that serve at least one stop place of the
feed version (stop_place_weather_site, nearest within the limit and the height band site), the list the
dwd-obs-*-now recorder sources sweep. Reads the database of DATABASE_URL (or POSTGRES_*) in a read-only
transaction.`;

async function commandObservationSites(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: { "feed-version": { type: "string" }, "seed-dir": { type: "string" } },
  });
  const feedVersion = Number(values["feed-version"]);
  const seedDir = values["seed-dir"] ?? "";
  if (!Number.isInteger(feedVersion) || feedVersion <= 0 || !isAbsolute(seedDir)) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  const db = createDatabase({
    databaseUrl: resolveDatabaseUrl(process.env),
    applicationName: "gerlines-observation-sites",
    maxConnections: 1,
  });
  try {
    const { rows, database } = await db.transaction().execute(async (trx) => {
      await sql`SET TRANSACTION READ ONLY`.execute(trx);
      const name = await sql<{ name: string }>`SELECT current_database() AS name`.execute(trx);
      return { rows: await servingSites(trx, feedVersion), database: name.rows[0]?.name ?? "" };
    });
    const list = siteList(
      rows,
      new Date().toISOString(),
      `stop_place_weather_site of feed version ${feedVersion} in database ${database}`,
    );
    const path = join(seedDir, SITE_LIST_PATH);
    await writeSiteList(path, list);
    process.stdout.write(`${path}: ${totalSites(list)} sites\n`);
    return 0;
  } finally {
    await db.destroy();
  }
}

async function main(argv: string[]): Promise<number> {
  const [name, ...args] = argv;
  if (name !== "observation-sites") {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  return commandObservationSites(args);
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`${errorMessage(error)}\n`);
    process.exitCode = 1;
  },
);
