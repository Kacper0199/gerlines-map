import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseCatalogue, parseListing, withinBounds } from "./mosmix-points.ts";

const CATALOGUE = "mosmix_stationskatalog.cfg";
const LISTING = "single_stations-listing.html";

const [inputs = "", out = ""] = process.argv.slice(2);
if (inputs === "" || out === "") {
  process.stderr.write(
    "usage: node src/weather/mosmix-points-build.ts <folder> <out.json>\n" +
      `reads ${CATALOGUE} (dwd.de MOSMIX station catalogue) and ${LISTING} (the MOSMIX_L single_stations/ listing),\n` +
      "each with its .meta.json sidecar (url, fetched_at, sha256); writes the points around Germany that have a file\n",
  );
  process.exit(2);
}

interface Meta {
  readonly url: string;
  readonly fetched_at: string;
  readonly sha256: string;
}

function input(name: string): { body: Buffer; meta: Meta } {
  const body = readFileSync(join(inputs, name));
  const meta = JSON.parse(readFileSync(join(inputs, `${name}.meta.json`), "utf8")) as Meta;
  const digest = createHash("sha256").update(body).digest("hex");
  if (meta.sha256 !== digest) throw new Error(`${name} does not match its sidecar's sha256`);
  return { body, meta };
}

const catalogue = input(CATALOGUE);
const listing = input(LISTING);
const folders = parseListing(listing.body.toString("utf8"));
const { points: all, skipped } = parseCatalogue(catalogue.body.toString("latin1"));
const points = all
  .filter(withinBounds)
  .filter(([id]) => folders.has(id))
  .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
const ids = new Set(points.map(([id]) => id));
if (ids.size !== points.length) throw new Error("a point id appears twice");

const table = {
  about:
    "MOSMIX forecast points around Germany (46.9 to 55.4 N, 5.4 to 15.5 E) that have a MOSMIX_L single-station file: id, name, latitude, longitude (decimal degrees, from DWD's DD.MM), height in metres. Deutscher Wetterdienst, CC BY 4.0. Built by apps/api/src/weather/mosmix-points-build.ts.",
  inputs: {
    [CATALOGUE]: {
      url: catalogue.meta.url,
      fetched: catalogue.meta.fetched_at,
      sha256: catalogue.meta.sha256,
    },
    [LISTING]: {
      url: listing.meta.url,
      fetched: listing.meta.fetched_at,
      sha256: listing.meta.sha256,
    },
  },
  counts: {
    catalogue: all.length + skipped.length,
    skipped,
    folders: folders.size,
    points: points.length,
  },
  points,
};
writeFileSync(
  out,
  `${JSON.stringify(table, null, 1).replace(/\[\n\s+("[^"]*"),\n\s+("[^"]*"),\n\s+(-?[\d.]+),\n\s+(-?[\d.]+),\n\s+(-?[\d.]+)\n\s+\]/g, "[$1, $2, $3, $4, $5]")}\n`,
);
process.stdout.write(
  `${points.length} points of ${all.length} in the catalogue, ${folders.size} folders\n`,
);
