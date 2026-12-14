import { writeFileSync } from "node:fs";
import { createDatabase } from "@gerlines/db";
import { DatabaseSearchSource } from "./timetable-source.ts";

const [serviceDate = "", out = ""] = process.argv.slice(2);
const databaseUrl = process.env.SEARCH_DATABASE_URL?.trim();
if (!databaseUrl || !/^\d{4}-\d{2}-\d{2}$/.test(serviceDate) || out === "") {
  process.stderr.write(
    "usage: SEARCH_DATABASE_URL=postgres://... node src/search/search-dump.ts <service date> <out.json>\n" +
      "writes the timetable records search loads for that day, read only\n",
  );
  process.exit(2);
}
const db = createDatabase({
  databaseUrl,
  applicationName: "gerlines-search-dump",
  maxConnections: 5,
  readOnly: true,
});
try {
  const started = performance.now();
  const data = await new DatabaseSearchSource(db).load(serviceDate);
  writeFileSync(out, JSON.stringify(data));
  process.stdout.write(
    `${serviceDate} version ${data.timetableVersion}: ${data.stations.length} stations, ${data.trains.length} trains, ${data.lines.length} lines in ${Math.round(performance.now() - started)} ms\n`,
  );
} finally {
  await db.destroy();
}
