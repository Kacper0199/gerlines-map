import type { DB } from "@gerlines/db";
import { ownHighSpeedProduct } from "@gerlines/schema/products";
import { type Kysely, sql } from "kysely";
import { isMissingTable } from "../search/timetable-source.ts";

export interface NetworkPlace {
  readonly id: string;
  readonly name: string;
  readonly eva: number | null;
  readonly lon: number | null;
  readonly lat: number | null;
  readonly land: string | null;
}

export interface NetworkRoute {
  readonly routeKey: string;
  readonly name: string | null;
  readonly operatorId: string | null;
  readonly operatorName: string | null;
  readonly agencyKey: string | null;
}

/** The trips of one route on one pattern, over every day of the version. */
export interface RoutePatternTrips {
  readonly route: NetworkRoute;
  readonly patternId: string;
  readonly category: string;
  readonly foreign: boolean;
  readonly product: string | null;
  readonly directionId: number | null;
  readonly trips: number;
}

export interface NetworkStation {
  readonly tier: number | null;
  readonly members: readonly number[];
}

/**
 * What a timetable version says of its network whatever the day: stop places, routes, the stops of every pattern as
 * indexes of `places`, and the stations of `station_tier`. Read once per version and kept, since every day view (lines,
 * pickers, the stops of a board row) is built from it; the 34,583 patterns of the 2026-10-19 feed hold 448,616 stops.
 */
export interface TimetableNetwork {
  readonly version: number;
  readonly places: readonly NetworkPlace[];
  readonly routes: ReadonlyMap<string, NetworkRoute>;
  readonly patterns: ReadonlyMap<string, readonly number[]>;
  readonly routePatterns: readonly RoutePatternTrips[];
  /** By the index of the station's own stop place. */
  readonly stations: ReadonlyMap<number, NetworkStation>;
}

async function optional<T>(read: () => Promise<T[]>): Promise<T[]> {
  try {
    return await read();
  } catch (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }
}

/** Places and pattern stops are read in one snapshot: the stops are the row numbers of the places. */
async function readStops(db: Kysely<DB>, version: number) {
  return db
    .transaction()
    .setIsolationLevel("repeatable read")
    .execute(async (snapshot) => {
      const places = await sql<Omit<NetworkPlace, "land">>`
        SELECT p.stop_place_id::text AS id, coalesce(d.name, p.name) AS name, p.eva, ST_X(p.geom) AS lon,
               ST_Y(p.geom) AS lat
          FROM stop_place p LEFT JOIN stop_place_display_name d ON d.stop_place_id = p.stop_place_id
         ORDER BY p.stop_place_id`.execute(snapshot);
      const patterns = await sql<{ pattern: string; stops: number[] }>`
        WITH place AS (
          SELECT stop_place_id, (row_number() OVER (ORDER BY stop_place_id) - 1)::int AS position FROM stop_place
        ),
        point AS MATERIALIZED (
          SELECT sp.stop_point_id, place.position FROM stop_point sp JOIN place USING (stop_place_id)
        )
        SELECT tps.trip_pattern_id::text AS pattern, array_agg(point.position ORDER BY tps.stop_index) AS stops
          FROM trip_pattern_stop tps JOIN point USING (stop_point_id)
         WHERE tps.feed_version_id = ${version}
         GROUP BY tps.trip_pattern_id`.execute(snapshot);
      return { places: places.rows, patterns: patterns.rows };
    });
}

/** Reads the network of one version; tables a database does not hold yet (Länder, tiers) leave their facts out. */
export async function readNetwork(db: Kysely<DB>, version: number): Promise<TimetableNetwork> {
  const [stops, routes, counts, lands, tiers] = await Promise.all([
    readStops(db, version),
    sql<NetworkRoute>`
      SELECT r.route_key AS "routeKey", r.short_name AS name, r.operator_id AS "operatorId",
             coalesce(o.brand_name, o.name) AS "operatorName", r.agency_key AS "agencyKey"
        FROM route r LEFT JOIN operator o ON o.operator_id = r.operator_id
       WHERE r.feed_version_id = ${version}`.execute(db),
    sql<{
      route_key: string;
      pattern: string;
      category: string;
      is_foreign: boolean;
      product: string | null;
      number: string | null;
      direction: number | null;
      trips: number;
    }>`
      SELECT t.route_key, t.trip_pattern_id::text AS pattern, t.category_code AS category,
             bool_and(t.is_foreign) AS is_foreign, min(tp.product) AS product,
             min(t.short_name) AS number, min(t.direction_id) AS direction,
             count(*)::int AS trips
        FROM trip t
        LEFT JOIN trip_product tp ON tp.feed_version_id = t.feed_version_id AND tp.trip_key = t.trip_key
       WHERE t.feed_version_id = ${version}
       GROUP BY t.route_key, t.trip_pattern_id, t.category_code`.execute(db),
    optional(async () => {
      const result = await sql<{ id: string; land: string }>`
        SELECT stop_place_id::text AS id, land_code AS land FROM stop_place_land
         WHERE land_code LIKE 'DE-%'`.execute(db);
      return result.rows;
    }),
    optional(async () => {
      const result = await sql<{ id: string; tier: number; members: string[] }>`
        SELECT station_id::text AS id, tier, member_ids::text[] AS members FROM station_tier
         WHERE feed_version_id = ${version}`.execute(db);
      return result.rows;
    }),
  ]);
  const landOf = new Map(lands.map(({ id, land }) => [id, land]));
  const places = stops.places.map((place) => ({ ...place, land: landOf.get(place.id) ?? null }));
  const indexOf = new Map(places.map((place, index) => [place.id, index]));
  const byKey = new Map(routes.rows.map((route) => [route.routeKey, route]));
  return {
    version,
    places,
    routes: byKey,
    patterns: new Map(stops.patterns.map((row) => [row.pattern, row.stops])),
    routePatterns: counts.rows.flatMap((row) => {
      const route = byKey.get(row.route_key);
      if (!route) return [];
      return [
        {
          route,
          patternId: row.pattern,
          category: row.category,
          foreign: row.is_foreign,
          product:
            row.product ??
            ownHighSpeedProduct({
              operatorId: route.operatorId,
              category: row.category,
              trainNumber: row.number,
            }),
          directionId: row.direction,
          trips: row.trips,
        },
      ];
    }),
    stations: new Map(
      tiers.flatMap(({ id, tier, members }) => {
        const index = indexOf.get(id);
        if (index === undefined) return [];
        return [[index, { tier, members: members.flatMap((own) => indexOf.get(own) ?? []) }]];
      }),
    ),
  };
}
