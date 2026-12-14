import { readFileSync, writeFileSync } from "node:fs";
import { createDatabase } from "@gerlines/db";
import { encodeAliasCorpus, writeCorpus } from "./golden-corpus.ts";
import type { TimetableSearchData } from "./records.ts";
import { DatabaseSearchSource } from "./timetable-source.ts";

const [stationsFrom = "", version = "", out = ""] = process.argv.slice(2);
const databaseUrl = process.env.SEARCH_DATABASE_URL?.trim();
if (!databaseUrl || out === "" || !/^\d+$/.test(version)) {
  process.stderr.write(
    "usage: SEARCH_DATABASE_URL=postgres://... node src/search/alias-corpus-build.ts <stations.json> <feed version> <out.json.gz>\n" +
      "stations from the search-dump.ts file the corpus stations came from; the aliases, regions and\n" +
      "station places of the version are read only from the database\n",
  );
  process.exit(2);
}
const stationDay: TimetableSearchData = JSON.parse(readFileSync(stationsFrom, "utf8"));
const stationNumber = new Map(stationDay.stations.map((station, n) => [station.id, n]));
const db = createDatabase({
  databaseUrl,
  applicationName: "gerlines-alias-corpus",
  maxConnections: 3,
  readOnly: true,
});
try {
  const data = await new DatabaseSearchSource(db).aliases(version);
  const about =
    `Aliases of towns, Länder and regions (place_alias, place_region; Wikidata, CC0) and, for each station ` +
    `of the corpus by its number, its town by the municipality key of its DWD warn cell (area_place of feed ` +
    `version ${version}, DWD and BKG GeoBasis-DE, DL-DE BY 2.0), the regions holding it and its tier ` +
    "(station_tier: DELFI GTFS and DB StaDa, CC BY 4.0). Built by apps/api/src/search/alias-corpus-build.ts.";
  const file = encodeAliasCorpus(data, stationNumber, about);
  const bytes = writeCorpus(file);
  writeFileSync(out, bytes);
  process.stdout.write(
    `${file.aliases.length} aliases, ${file.stationPlaces.length} of ${stationDay.stations.length} stations placed: ${bytes.length} bytes\n`,
  );
} finally {
  await db.destroy();
}
