import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  abroadByEva,
  type ForeignPlace,
  isUnitLabel,
  keptLabel,
  townOf,
} from "./foreign-places.ts";
import { readCorpus } from "./golden-corpus.ts";

const [inputs = "", corpusPath = "", out = ""] = process.argv.slice(2);
if (inputs === "" || corpusPath === "" || out === "") {
  process.stderr.write(
    "usage: node src/search/foreign-places-build.ts <inputs of foreign-places-fetch.ts> <search-corpus.json.gz> <out.json>\n" +
      "reads the two Wikidata answers and the corpus stations abroad; writes the towns abroad whose German,\n" +
      "English or Polish label differs from the names their stations begin with\n",
  );
  process.exit(2);
}

type Binding = Readonly<Record<string, { value: string; "xml:lang"?: string } | undefined>>;

/** Each input's sha256, checked against the one its sidecar recorded when it was fetched. */
const sha256: Record<string, string> = {};
function bindings(name: string): Binding[] {
  const body = readFileSync(join(inputs, `${name}.json`));
  const digest = createHash("sha256").update(body).digest("hex");
  const meta = JSON.parse(readFileSync(join(inputs, `${name}.json.meta.json`), "utf8"));
  if (meta.sha256 !== digest) throw new Error(`${name}.json does not match its sidecar's sha256`);
  sha256[`${name}.json`] = digest;
  return JSON.parse(body.toString("utf8")).results.bindings;
}
const itemOf = (binding: Binding, key: string) =>
  binding[key]?.value.replace("http://www.wikidata.org/entity/", "");

const labels = new Map<string, Map<string, string>>();
for (const binding of bindings("labels")) {
  const item = itemOf(binding, "item");
  const label = binding.label;
  if (item === undefined || label === undefined) continue;
  const held = labels.get(item) ?? new Map<string, string>();
  held.set(label["xml:lang"] ?? "", label.value);
  labels.set(item, held);
}
const labelsOf = (item: string) => [...new Set(labels.get(item)?.values() ?? [])];
const unitOf = (item: string) =>
  ["de", "en"].some((language) => {
    const label = labels.get(item)?.get(language);
    return label !== undefined && isUnitLabel(label);
  });

/** The areas of each station code by level: P131 one, two and three levels up. */
const areas = new Map<string, string[][]>();
for (const binding of bindings("stations")) {
  const code = binding.code?.value;
  if (code === undefined) continue;
  const levels = areas.get(code) ?? [[], [], []];
  ["a1", "a2", "a3"].forEach((key, level) => {
    const item = itemOf(binding, key);
    if (item !== undefined && !levels[level]?.includes(item)) levels[level]?.push(item);
  });
  areas.set(code, levels);
}

const data = readCorpus(corpusPath);
const local = new Map<string, Set<string>>();
let matched = 0;
let unmatched = 0;
for (const station of data.stations) {
  const levels = abroadByEva(station.eva) ? areas.get(String(station.eva)) : undefined;
  if (levels === undefined) continue;
  const town = townOf([station.name, ...(station.otherNames ?? [])], levels, labelsOf, unitOf);
  if (town === null) {
    unmatched += 1;
    continue;
  }
  matched += 1;
  const held = local.get(town.item) ?? new Set<string>();
  for (const name of town.local) held.add(name);
  local.set(town.item, held);
}

const places: ForeignPlace[] = [];
const byNumber = ([a]: [string, unknown], [b]: [string, unknown]) =>
  Number(a.slice(1)) - Number(b.slice(1));
for (const [item, held] of [...local].sort(byNumber)) {
  const localNames = [...held].sort();
  const names: Record<string, string> = {};
  for (const language of ["de", "en", "pl"] as const) {
    const label = labels.get(item)?.get(language);
    const name = label === undefined ? null : keptLabel(label, localNames);
    if (name !== null) names[language] = name;
  }
  if (Object.keys(names).length > 0) places.push({ item, local: localNames, names });
}

const file = {
  about:
    "Towns abroad with a station in the timetable and their labels in German, English and Polish where they " +
    "differ from the names their stations begin with. Wikidata (CC0): stations by EVA number (P954, P722), their " +
    "administrative areas (P131, three levels), the labels of those areas. Built by " +
    "apps/api/src/search/foreign-places-build.ts.",
  fetched: JSON.parse(readFileSync(join(inputs, "labels.json.meta.json"), "utf8")).fetched_at,
  inputs: sha256,
  places,
};
writeFileSync(out, `${JSON.stringify(file, null, 2)}\n`);
execFileSync("pnpm", ["exec", "biome", "format", "--write", out], { stdio: "ignore" });
process.stdout.write(
  `${matched} stations matched a town, ${unmatched} not; ${local.size} towns, ${places.length} with a label of their own\n`,
);
