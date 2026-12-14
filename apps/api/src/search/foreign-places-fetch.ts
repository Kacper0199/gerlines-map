import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildUserAgent } from "../config.ts";
import { abroadByEva, FOREIGN_LABEL_LANGUAGES } from "./foreign-places.ts";
import { readCorpus } from "./golden-corpus.ts";

const ENDPOINT = "https://query.wikidata.org/sparql";
const PAUSE_MS = 5_000;
const VERSION = "api-search-foreign-0.1.0";
const LICENCE = "CC0-1.0 (Wikidata)";

const [corpusPath = "", outDir = ""] = process.argv.slice(2);
if (corpusPath === "" || outDir === "") {
  process.stderr.write(
    "usage: node --env-file=<main>/.env src/search/foreign-places-fetch.ts <search-corpus.json.gz> <out dir>\n" +
      "asks Wikidata twice: the stations abroad by their EVA number (IBNR P954 or UIC code P722) with three\n" +
      "levels of their administrative area (P131), then the labels of those areas\n",
  );
  process.exit(2);
}

function stationsQuery(codes: readonly string[]): string {
  return `SELECT ?code ?station ?a1 ?a2 ?a3 WHERE {
  VALUES ?code { ${codes.map((code) => `"${code}"`).join(" ")} }
  { ?station wdt:P954 ?code } UNION { ?station wdt:P722 ?code }
  OPTIONAL { ?station wdt:P131 ?a1 .
    OPTIONAL { ?a1 wdt:P131 ?a2 . OPTIONAL { ?a2 wdt:P131 ?a3 } } }
}
`;
}

function labelsQuery(items: readonly string[]): string {
  const languages = FOREIGN_LABEL_LANGUAGES.map((language) => `"${language}"`).join(",");
  return `SELECT ?item ?label WHERE {
  VALUES ?item { ${items.map((item) => `wd:${item}`).join(" ")} }
  ?item rdfs:label ?label .
  FILTER(LANG(?label) IN (${languages}))
}
`;
}

const userAgent = buildUserAgent(process.env, VERSION);
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

async function ask(name: string, query: string): Promise<{ results: { bindings: unknown[] } }> {
  const body = new URLSearchParams({ query }).toString();
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "User-Agent": userAgent,
      Accept: "application/sparql-results+json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
  if (!response.ok) throw new Error(`${name}: Wikidata answered HTTP ${response.status}`);
  const text = await response.text();
  writeFileSync(join(outDir, `${name}.rq`), query);
  writeFileSync(join(outDir, `${name}.json`), text);
  const meta = {
    method: "POST",
    url: ENDPOINT,
    request_sha256: sha256(body),
    fetched_at: new Date().toISOString(),
    sha256: sha256(text),
    bytes: Buffer.byteLength(text),
    licence: LICENCE,
    user_agent: "APP_NAME/version (+APP_CONTACT) from .env, value not recorded",
  };
  writeFileSync(join(outDir, `${name}.json.meta.json`), `${JSON.stringify(meta, null, 2)}\n`);
  process.stdout.write(`${name}: ${meta.bytes} bytes\n`);
  return JSON.parse(text);
}

type Binding = Readonly<Record<string, { value: string } | undefined>>;
const itemOf = (binding: Binding, key: string) =>
  binding[key]?.value.replace("http://www.wikidata.org/entity/", "");

mkdirSync(outDir, { recursive: true });
const data = readCorpus(corpusPath);
const codes = [
  ...new Set(data.stations.flatMap((s) => (abroadByEva(s.eva) ? [String(s.eva)] : []))),
].sort();
const stations = await ask("stations", stationsQuery(codes));
const items = new Set<string>();
for (const binding of stations.results.bindings as Binding[]) {
  for (const key of ["a1", "a2", "a3"]) {
    const item = itemOf(binding, key);
    if (item !== undefined) items.add(item);
  }
}
await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
await ask("labels", labelsQuery([...items].sort()));
writeFileSync(
  join(outDir, "SOURCE.json"),
  `${JSON.stringify(
    {
      source: "Wikidata Query Service",
      licence: LICENCE,
      codes: codes.length,
      areas: items.size,
      built_by: "apps/api/src/search/foreign-places-fetch.ts",
    },
    null,
    2,
  )}\n`,
);
