import { readFileSync, writeFileSync } from "node:fs";
import { encodeCorpus, writeCorpus } from "./golden-corpus.ts";
import { parsePlaces } from "./places.ts";
import type { TimetableSearchData } from "./records.ts";

const [stationsFrom = "", trainsFrom = "", placesFile = "", out = ""] = process.argv.slice(2);
if (out === "") {
  process.stderr.write(
    "usage: node src/search/golden-corpus-build.ts <stations.json> <trains.json> <places.tsv> <out.json.gz>\n" +
      "stations from one search-dump.ts file, trains and lines from another (they may be the same)\n",
  );
  process.exit(2);
}
const read = (path: string): TimetableSearchData => JSON.parse(readFileSync(path, "utf8"));
const stationDay = read(stationsFrom);
const trainDay = read(trainsFrom);
const places = parsePlaces(readFileSync(placesFile, "utf8"));
const about =
  `Search ranking corpus: stations of ${stationDay.serviceDate} (timetable version ${stationDay.timetableVersion}), ` +
  `trains and lines of ${trainDay.serviceDate} (version ${trainDay.timetableVersion}), DELFI GTFS (CC BY 4.0) ` +
  "with DB StaDa names (CC BY 4.0); places from BKG VG250 (DL-DE BY 2.0) with Natural Earth names " +
  "(public domain). Built by apps/api/src/search/golden-corpus-build.ts.";
const file = encodeCorpus(
  {
    serviceDate: trainDay.serviceDate,
    timetableVersion: trainDay.timetableVersion,
    stations: stationDay.stations,
    trains: trainDay.trains,
    lines: trainDay.lines,
    places,
  },
  about,
);
const bytes = writeCorpus(file);
writeFileSync(out, bytes);
process.stdout.write(
  `${file.stations.length} stations, ${file.trains.length} trains, ${file.lines.length} lines, ${file.places.length} places: ${bytes.length} bytes\n`,
);
