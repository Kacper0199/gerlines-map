import { writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { createDatabase, resolveDatabaseUrl } from "@gerlines/db";
import { sql } from "kysely";
import { buildRailNetwork, type CountedShape, type LonLat } from "./rail-network.ts";

const [serviceDate = "", out = ""] = process.argv.slice(2);
if (!/^\d{4}-\d{2}-\d{2}$/.test(serviceDate) || out === "") {
  process.stderr.write(
    "usage: DATABASE_URL=postgres://... node src/map-data/rail-network-build.ts <service date> <out.geojson>\n" +
      "lays the matched track shapes (ODbL) of the trains planned that day into one simplified network, read only\n",
  );
  process.exit(2);
}

const BATCH = 400;
const weekday = (new Date(`${serviceDate}T00:00:00Z`).getUTCDay() + 6) % 7;
const db = createDatabase({
  databaseUrl: resolveDatabaseUrl(process.env),
  applicationName: "gerlines-rail-network-build",
  maxConnections: 1,
  readOnly: true,
});

try {
  const { rows: counted } = await sql<{ shape_hash: string; trips: number }>`
    WITH version AS (
      SELECT feed_version_id FROM feed_version
       WHERE status = 'loaded' AND ${serviceDate}::date BETWEEN valid_from AND valid_to
       ORDER BY published_on DESC LIMIT 1
    ), active AS (
      SELECT c.service_key FROM service_calendar c JOIN version USING (feed_version_id)
       WHERE ${serviceDate}::date BETWEEN c.start_date AND c.end_date AND (c.weekdays >> ${weekday}::int) & 1 = 1
      UNION
      SELECT d.service_key FROM service_calendar_date d JOIN version USING (feed_version_id)
       WHERE d.service_date = ${serviceDate}::date AND d.exception_type = 1
      EXCEPT
      SELECT d.service_key FROM service_calendar_date d JOIN version USING (feed_version_id)
       WHERE d.service_date = ${serviceDate}::date AND d.exception_type = 2
    )
    SELECT s.shape_hash, count(*)::int AS trips
      FROM trip t
      JOIN version USING (feed_version_id)
      JOIN active USING (service_key)
      JOIN trip_pattern_shape s ON s.feed_version_id = t.feed_version_id AND s.trip_pattern_id = t.trip_pattern_id
      JOIN shape_pattern p ON p.shape_hash = s.shape_hash AND p.licence = 'ODbL-1.0' AND p.qa_status = 'pass'
     GROUP BY s.shape_hash
     ORDER BY s.shape_hash`.execute(db);
  const shapes: CountedShape[] = [];
  for (let i = 0; i < counted.length; i += BATCH) {
    const batch = counted.slice(i, i + BATCH);
    const trips = new Map(batch.map((row) => [row.shape_hash, row.trips]));
    const { rows } = await sql<{ shape_hash: string; line: string }>`
      SELECT shape_hash, ST_AsGeoJSON(ST_Simplify(ST_Force2D(geom), 0.00012), 5) AS line
        FROM shape_pattern WHERE shape_hash = ANY (${[...trips.keys()]}::text[])
       ORDER BY shape_hash`.execute(db);
    for (const row of rows) {
      const { coordinates } = JSON.parse(row.line) as { coordinates: LonLat[] };
      shapes.push({ trips: trips.get(row.shape_hash) ?? 0, points: coordinates });
    }
  }
  const groups = buildRailNetwork(shapes);
  const collection = {
    type: "FeatureCollection",
    about: `Rail lines of the trains planned on ${serviceDate}, from track shapes matched to OpenStreetMap. Contains information from OpenStreetMap contributors, ODbL 1.0, and the timetable of DELFI e.V., CC BY 4.0. Built by apps/api/src/map-data/rail-network-build.ts.`,
    features: groups.map(({ traffic, lines }) => ({
      type: "Feature",
      properties: { traffic },
      geometry: { type: "MultiLineString", coordinates: lines },
    })),
  };
  const body = `${JSON.stringify(collection)}\n`;
  writeFileSync(out, body);
  const lines = groups.flatMap((group) => group.lines);
  process.stdout.write(
    `${shapes.length} shapes, ${lines.length} lines, ${lines.reduce((sum, line) => sum + line.length, 0)} points, ` +
      `${body.length} bytes, ${gzipSync(body, { level: 9 }).length} gzip\n`,
  );
} finally {
  await db.destroy();
}
