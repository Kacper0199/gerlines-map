import { mkdir, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

const USAGE = `Records the example answers of packages/schema/examples from a running API.
node apps/api/scripts/record-board-examples.mjs --api http://127.0.0.1:8787 --at 2026-11-07T09:30:00Z
  --station UUID --line LINE_ID [--only line-profile] [--out packages/schema/examples]`;

const { values } = parseArgs({
  options: {
    api: { type: "string" },
    at: { type: "string" },
    station: { type: "string" },
    line: { type: "string" },
    only: { type: "string" },
    out: { type: "string", default: "packages/schema/examples" },
  },
});
if (!values.api || !values.at || !values.station || !values.line) {
  process.stderr.write(`${USAGE}\n`);
  process.exit(2);
}

const NEUTRAL = "external.emergency";

async function read(path, query = {}) {
  const url = new URL(`/api/v1/${path}`, values.api);
  for (const [name, value] of Object.entries({ at: values.at, ...query })) {
    url.searchParams.set(name, value);
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url.pathname} answered ${response.status}`);
  return response.json();
}

/** Rows with a cause that involves persons stay out of a committed file altogether. */
const withoutPersons = (board) => ({
  ...board,
  rows: board.rows.filter((row) => !row.causes.includes(NEUTRAL)),
});

const line = encodeURIComponent(values.line);
const profile = await read(`lines/${line}/profile`, { hours: "true" });
const trips = await read(`lines/${line}/trips`);
const examples = {
  "station-board": withoutPersons(await read(`stations/${values.station}/board`, { limit: "16" })),
  "station-board-arrivals": withoutPersons(
    await read(`stations/${values.station}/board`, { limit: "6", direction: "arrivals" }),
  ),
  lines: await read("lines", { limit: "12" }),
  line: await read(`lines/${line}`),
  "line-profile": {
    ...profile,
    directions: profile.directions.map((direction) => ({
      ...direction,
      hours: direction.hours.slice(0, 3),
    })),
  },
  "line-trips": {
    ...trips,
    trips: trips.trips.filter((_, index) => index % 12 === 0).slice(0, 12),
  },
  "running-trains": await read("trains/running", { limit: "12" }),
  stations: await read("stations", { limit: "12" }),
};

await mkdir(values.out, { recursive: true });
for (const [name, answer] of Object.entries(examples)) {
  if (values.only !== undefined && values.only !== name) continue;
  await writeFile(`${values.out}/${name}.json`, `${JSON.stringify(answer, null, 2)}\n`);
  process.stdout.write(`${name}.json\n`);
}
