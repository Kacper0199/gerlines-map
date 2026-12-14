import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { type AliasCorpusFile, readCorpus, withAliasCorpus } from "../src/search/golden-corpus.ts";
import { parsePlaces } from "../src/search/places.ts";
import type { SearchData } from "../src/search/records.ts";
import { SearchIndex } from "../src/search/search-index.ts";

const [dataFile = "", placesFile = "", aliasesFile = ""] = process.argv.slice(2);
const gc = (globalThis as { gc?: () => void }).gc;
if (dataFile === "" || gc === undefined) {
  process.stderr.write(
    "usage: node --expose-gc test/search-changeover.ts <search-dump.json | corpus.json.gz> [places.tsv] [aliases.json.gz]\n" +
      "the heap while a day or timetable change builds the new index and the old one still answers\n",
  );
  process.exit(2);
}
const heap = (): number => {
  gc();
  gc();
  return process.memoryUsage().heapUsed;
};
const mib = (bytes: number) => `${(bytes / 2 ** 20).toFixed(1)} MiB`;
const loaded = (): SearchData => {
  if (dataFile.endsWith(".json.gz")) return readCorpus(dataFile);
  const places = placesFile === "" ? [] : parsePlaces(readFileSync(placesFile, "utf8"));
  return { ...JSON.parse(readFileSync(dataFile, "utf8")), places };
};
const load = (): SearchData => {
  if (aliasesFile === "") return loaded();
  const file: AliasCorpusFile = JSON.parse(gunzipSync(readFileSync(aliasesFile)).toString("utf8"));
  return withAliasCorpus(loaded(), file);
};

const start = heap();
const startRss = process.memoryUsage().rss;
let today: SearchData | null = load();
let serving: SearchIndex | null = await SearchIndex.build(today);
const oneDay = heap() - start;
const tomorrow = load();
const withNext = heap() - start;
let sampledHeap = 0;
let sampledRss = 0;
const next = await SearchIndex.build(tomorrow, {
  pause: async () => {
    const { heapUsed, rss } = process.memoryUsage();
    sampledHeap = Math.max(sampledHeap, heapUsed);
    sampledRss = Math.max(sampledRss, rss);
    await new Promise((resolve) => setImmediate(resolve));
  },
});
const both = heap() - start;
serving.search("Köln", { limit: 1, locale: "de" });
serving = null;
today = null;
const after = heap() - start;
next.search("Köln", { limit: 1, locale: "de" });
const lines = [
  `data ${dataFile}`,
  `one day serving (records and index): ${mib(oneDay)}`,
  `plus the next day's records loaded: ${mib(withNext)}`,
  `both days and both indexes, after the new build: ${mib(both)}`,
  `highest heap seen during the build, without forcing GC: ${mib(sampledHeap - start)}`,
  `highest RSS seen during the build: ${mib(sampledRss)} (process RSS at start ${mib(startRss)})`,
  `after the old day is released: ${mib(after)}`,
];
process.stdout.write(`${lines.join("\n")}\n`);
