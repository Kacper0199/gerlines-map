import { fileURLToPath } from "node:url";
import { resultKey } from "../src/search/golden.ts";
import { readCorpus } from "../src/search/golden-corpus.ts";
import type { SearchIndex as Index } from "../src/search/search-index.ts";

const [
  before = "",
  corpus = fileURLToPath(new URL("fixtures/search-corpus.json.gz", import.meta.url)),
  aliases = "",
] = process.argv.slice(2);
if (before === "") {
  process.stderr.write(
    "usage: node test/search-compare.ts <search-index.ts of the engine to compare with> [corpus.json.gz] [aliases.json.gz]\n" +
      "asks both engines every station name, every place name of rank 1 or more and every line name of the\n" +
      "corpus, and lists the names whose first answer or first three answers differ; with an alias file\n" +
      "(WP-13.5) only this engine gets its aliases and regions, the other the corpus as it is\n" +
      "(the other engine's folder needs its fold.ts, slices.ts, records.ts and, if it imports them, edits.ts\n" +
      "and term-index.ts beside it, for example from `git show main:apps/api/src/search/<file>`)\n",
  );
  process.exit(2);
}

const TOP = 3;
const data = readCorpus(corpus);
const withAliases = aliases === "" ? data : readCorpus(corpus, aliases);
const german = new Map(withAliases.places.map((place) => [place.id, place.names.de]));
const keyOf = (id: string) => german.get(id) ?? id;
const { SearchIndex: Before } = (await import(before)) as { SearchIndex: typeof Index };
const { SearchIndex: After } = (await import("../src/search/search-index.ts")) as {
  SearchIndex: typeof Index;
};
const engines = [Before.of(data), After.of(withAliases)] as const;
const answers = (index: Index, query: string) =>
  index.search(query, { limit: 10, locale: "de" }).map((result) => resultKey(result, keyOf));

const queries = [
  ...new Set([
    ...data.stations.map((station) => station.name),
    ...data.places.filter((place) => place.rank >= 1).map((place) => place.names.de),
    ...data.lines.map((line) => line.line),
  ]),
];
const firstChanged: string[] = [];
const topChanged: string[] = [];
for (const query of queries) {
  const [was, is] = engines.map((index) => answers(index, query).slice(0, TOP)) as [
    string[],
    string[],
  ];
  const line = `${query}: before ${was.join(" ; ")} | after ${is.join(" ; ")}`;
  if (was[0] !== is[0]) firstChanged.push(line);
  else if (was.some((key, at) => is[at] !== key)) topChanged.push(line);
}
const report = [
  `${queries.length} exact names: first answer changed for ${firstChanged.length}, places 2 and 3 for ${topChanged.length}`,
  ...firstChanged.map((line) => `first ${line}`),
  ...topChanged.map((line) => `top3 ${line}`),
];
process.stdout.write(`${report.join("\n")}\n`);
