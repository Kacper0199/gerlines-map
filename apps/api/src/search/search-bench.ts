import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { SearchLocale } from "@gerlines/schema/search";
import { goldenReport, readGolden, scoreGolden } from "./golden.ts";
import {
  type AliasCorpusFile,
  decodeCorpus,
  readCorpus,
  withAliasCorpus,
} from "./golden-corpus.ts";
import { parsePlaces } from "./places.ts";
import type { SearchData } from "./records.ts";
import type { SearchIndex as Index } from "./search-index.ts";

const ROUNDS = 4;
const [dataFile = "", placesFile = "", engine = "./search-index.ts", aliasesFile = ""] =
  process.argv.slice(2);
const gc = (globalThis as { gc?: () => void }).gc;
if (dataFile === "" || gc === undefined) {
  process.stderr.write(
    "usage: node --expose-gc src/search/search-bench.ts <search-dump.json | corpus.json.gz> [places.tsv] [engine module] [aliases.json.gz]\n" +
      "measures build time, heap and query times of the search index over the golden queries;\n" +
      "an alias file of alias-corpus-build.ts adds the aliases, regions and station places (WP-13.5)\n",
  );
  process.exit(2);
}
const heap = (): number => {
  gc();
  gc();
  return process.memoryUsage().heapUsed;
};
const mib = (bytes: number) => (bytes / 2 ** 20).toFixed(1);

function withAliases(data: SearchData): SearchData {
  if (aliasesFile === "") return data;
  const file: AliasCorpusFile = JSON.parse(gunzipSync(readFileSync(aliasesFile)).toString("utf8"));
  return withAliasCorpus(data, file);
}

function loaded(): SearchData {
  if (dataFile.endsWith(".json.gz")) {
    return dataFile.includes("corpus")
      ? readCorpus(dataFile)
      : decodeCorpus(JSON.parse(gunzipSync(readFileSync(dataFile)).toString("utf8")));
  }
  const timetable = JSON.parse(readFileSync(dataFile, "utf8"));
  const places = placesFile === "" ? [] : parsePlaces(readFileSync(placesFile, "utf8"));
  return { ...timetable, places };
}

const fixtures = new URL("../../test/fixtures/", import.meta.url);
const golden = readGolden(new URL("search-golden.json", fixtures).pathname);
const { SearchIndex } = (await import(engine)) as { SearchIndex: typeof Index };

const before = heap();
const data = withAliases(loaded());
const withData = heap();
let started = performance.now();
let index: Index | null = SearchIndex.of(data);
const buildMs = performance.now() - started;
const withIndex = heap();
index = null;
started = performance.now();
const pauses: number[] = [];
let last = performance.now();
index = await SearchIndex.build(data, {
  pause: async () => {
    const now = performance.now();
    pauses.push(now - last);
    await new Promise((resolve) => setImmediate(resolve));
    last = performance.now();
  },
});
const slicedMs = performance.now() - started;
pauses.sort((a, b) => a - b);

const queries = [...golden.queries, ...golden.exonyms, ...golden.aliases, ...golden.heldOut];
const typing = golden.queries
  .filter((_, n) => n % 12 === 0)
  .flatMap((query) =>
    Array.from({ length: query.q.length }, (_, k) => ({ ...query, q: query.q.slice(0, k + 1) })),
  );
const times: number[] = [];
const typingTimes: number[] = [];
const run = (list: readonly { q: string; locale: SearchLocale }[], into: number[]) => {
  for (let round = 0; round < ROUNDS; round += 1) {
    for (const query of list) {
      const at = performance.now();
      index?.search(query.q, { limit: 10 + round, locale: query.locale });
      into.push(performance.now() - at);
    }
  }
};
run(queries, times);
run(typing, typingTimes);
const percentile = (list: number[], p: number) => {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
};
const score = scoreGolden(golden.queries, data, (query) =>
  (index as Index).search(query.q, { limit: 10, locale: query.locale }),
);
const exonyms = scoreGolden(golden.exonyms, data, (query) =>
  (index as Index).search(query.q, { limit: 10, locale: query.locale }),
);
const aliases = scoreGolden(golden.aliases, data, (query) =>
  (index as Index).search(query.q, { limit: 10, locale: query.locale }),
);
const heldOut = scoreGolden(golden.heldOut, data, (query) =>
  (index as Index).search(query.q, { limit: 10, locale: query.locale }),
);
const lines = [
  `engine ${engine}, data ${dataFile}`,
  `records: ${data.stations.length} stations, ${data.trains.length} trains, ${data.lines.length} lines, ${data.places.length} places`,
  `heap: records ${mib(withData - before)} MiB, index on top of them ${mib(withIndex - withData)} MiB`,
  `build at once ${buildMs.toFixed(0)} ms; in slices ${slicedMs.toFixed(0)} ms, longest slice ${(pauses[pauses.length - 1] ?? 0).toFixed(1)} ms`,
  `golden queries (${queries.length} x ${ROUNDS}, no cache): p50 ${percentile(times, 0.5).toFixed(2)} ms, p95 ${percentile(times, 0.95).toFixed(2)} ms, max ${percentile(times, 1).toFixed(2)} ms`,
  `keystrokes (${typing.length} prefixes x ${ROUNDS}): p50 ${percentile(typingTimes, 0.5).toFixed(2)} ms, p95 ${percentile(typingTimes, 0.95).toFixed(2)} ms, max ${percentile(typingTimes, 1).toFixed(2)} ms`,
  `golden ${goldenReport(score)}`,
  `exonyms top 1 ${exonyms.top1}/${exonyms.total}, top 3 ${exonyms.top3}/${exonyms.total}`,
  `aliases top 1 ${aliases.top1}/${aliases.total}, top 3 ${aliases.top3}/${aliases.total}`,
  `held out top 1 ${heldOut.top1}/${heldOut.total}, top 3 ${heldOut.top3}/${heldOut.total}`,
];
process.stdout.write(`${lines.join("\n")}\n`);
