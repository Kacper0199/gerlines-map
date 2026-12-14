import type {
  LineDetail,
  LineDirection,
  LineStop,
  LinesAnswer,
  LineVariant,
} from "@gerlines/schema/lines";
import { serviceInstant } from "@gerlines/schema/service-day";
import { sql } from "kysely";
import { type Page, pageOf } from "../boards/page.ts";
import { Memo, runsOn, type TimetableReader } from "../boards/timetable.ts";
import { TIMETABLE_SOURCE } from "../search/timetable-source.ts";
import type { SourceCatalog, SourceUse } from "../stats/source-catalog.ts";
import { throttledLog } from "../throttled-log.ts";
import {
  type CatalogueLine,
  type CataloguePlace,
  type LineCatalogue,
  type LineCatalogues,
  resolveLine,
  type ShapeFacts,
} from "./catalogue.ts";
import type { RoutePattern } from "./group.ts";
import { type LineFilter, listLines } from "./list.ts";

/** Degrees of the simplification tolerance: about 20 m. */
const SIMPLIFY_DEGREES = 0.0002;
const DETAIL_TTL_MS = 60 * 60_000;
const DETAILS_MAX = 400;
const VARIANTS_MAX = 40;
const DAYTIME = { from: 6 * 3600, to: 20 * 3600 };
const HEADWAY_MIN_DEPARTURES = 4;

export interface LineShape {
  readonly kind: LineDirection["geometry"]["kind"];
  readonly coordinates: [number, number][];
  readonly lengthM: number | null;
  /** Arc length of each stop of the pattern. */
  readonly stopArcM: readonly number[] | null;
}

const NO_SHAPE: LineShape = { kind: "none", coordinates: [], lengthM: null, stopArcM: null };

const placeRef = ({ id, name }: CataloguePlace) => ({ stopPlaceId: id, name });

function medianHeadway(departures: readonly number[]): number | null {
  const daytime = [...new Set(departures)]
    .filter((time) => time >= DAYTIME.from && time <= DAYTIME.to)
    .sort((a, b) => a - b);
  if (daytime.length < HEADWAY_MIN_DEPARTURES) return null;
  const gaps = daytime.slice(1).map((time, index) => time - (daytime[index] as number));
  gaps.sort((a, b) => a - b);
  return Math.max(1, Math.round((gaps[Math.floor(gaps.length / 2)] as number) / 60));
}

/** The lines of the timetable: the list with its filters and the detail of one line. */
export class LinesService {
  readonly catalogues: LineCatalogues;
  private readonly timetable: TimetableReader;
  private readonly catalog: Pick<SourceCatalog, "block">;
  private readonly details: Memo<LineDetail | null>;
  private readonly shapes: Memo<LineShape>;
  private readonly log: (line: string) => void;

  constructor(deps: {
    readonly timetable: TimetableReader;
    readonly catalogues: LineCatalogues;
    readonly catalog: Pick<SourceCatalog, "block">;
    readonly logger: { error(line: string): void };
    readonly elapsed?: () => number;
  }) {
    this.timetable = deps.timetable;
    this.catalogues = deps.catalogues;
    this.catalog = deps.catalog;
    this.details = new Memo(DETAILS_MAX, deps.elapsed);
    this.shapes = new Memo(DETAILS_MAX * 2, deps.elapsed);
    this.log = throttledLog((line) => deps.logger.error(line), deps.elapsed);
  }

  async list(
    atMs: number,
    filter: LineFilter,
    cursor: string | undefined,
    limit: number,
  ): Promise<LinesAnswer> {
    const catalogue = await this.catalogues.at(atMs);
    const { lines, facets } = listLines(catalogue, filter);
    const page: Page<(typeof lines)[number]> = pageOf(
      lines,
      ({ id }) => id,
      { filter, day: catalogue.serviceDate },
      cursor,
      limit,
    );
    const colours = page.items.flatMap(({ colour }) => (colour ? [colour.sourceId] : []));
    return {
      at: new Date(atMs).toISOString(),
      serviceDate: catalogue.serviceDate,
      timetableVersion: catalogue.version.label,
      total: lines.length,
      lines: [...page.items],
      nextCursor: page.nextCursor,
      facets,
      ...(await this.sources(catalogue, colours)),
    };
  }

  catalogueAt(atMs: number): Promise<LineCatalogue> {
    return this.catalogues.at(atMs);
  }

  async find(
    atMs: number,
    id: string,
  ): Promise<{ catalogue: LineCatalogue; line: CatalogueLine } | null> {
    const catalogue = await this.catalogues.at(atMs);
    const line = resolveLine(catalogue, id);
    return line && { catalogue, line };
  }

  async detail(atMs: number, id: string): Promise<LineDetail | null> {
    const found = await this.find(atMs, id);
    if (!found) return null;
    const { catalogue, line } = found;
    const key = `${catalogue.version.id}:${catalogue.serviceDate}:${line.summary.id}`;
    const detail = await this.details.get(key, DETAIL_TTL_MS, () => this.build(catalogue, line));
    return detail && { ...detail, at: new Date(atMs).toISOString() };
  }

  /** The sources block of a line answer: the timetable, with the colours' and the observations' sources it used. */
  async sources(
    catalogue: LineCatalogue,
    colours: readonly string[],
    uses: readonly SourceUse[] = [],
  ): Promise<Pick<LinesAnswer, "sources">> {
    const day = catalogue.serviceDate;
    try {
      const sources = await this.catalog.block([
        {
          id: TIMETABLE_SOURCE,
          role: "timetable",
          version: catalogue.version.label,
          from: day,
          to: day,
        },
        ...[...new Set(colours)].map((id) => ({ id, role: "names" as const })),
        ...uses,
      ]);
      return { sources };
    } catch (error) {
      this.log(`line sources failed: ${error instanceof Error ? error.message : String(error)}`);
      return {};
    }
  }

  /** The simplified track of a pattern with the arc length of its stops. */
  shapeOf(catalogue: LineCatalogue, pattern: RoutePattern): Promise<LineShape> {
    const facts = catalogue.shapes.get(pattern.patternId);
    if (!facts) return Promise.resolve(NO_SHAPE);
    return this.shapes.get(facts.hash, DETAIL_TTL_MS, () => this.readShape(facts));
  }

  private async readShape(facts: ShapeFacts): Promise<LineShape> {
    const result = await sql<{ geometry: string; arcs: number[] }>`
      SELECT ST_AsGeoJSON(ST_SimplifyPreserveTopology(ST_Force2D(geom), ${SIMPLIFY_DEGREES}), 5) AS geometry,
             stop_arc_m AS arcs
        FROM shape_pattern WHERE shape_hash = ${facts.hash}`.execute(this.timetable.db);
    const row = result.rows[0];
    if (!row) return NO_SHAPE;
    const { coordinates } = JSON.parse(row.geometry) as { coordinates: [number, number][] };
    return {
      kind: facts.measured ? "measured" : "straight",
      coordinates,
      lengthM: facts.measured ? facts.lengthM : null,
      stopArcM: facts.measured ? row.arcs : null,
    };
  }

  private async build(catalogue: LineCatalogue, line: CatalogueLine): Promise<LineDetail> {
    const directions = await Promise.all(
      ([0, 1] as const).map((direction) => this.direction(catalogue, line, direction)),
    );
    return {
      line: line.summary,
      at: new Date(0).toISOString(),
      serviceDate: catalogue.serviceDate,
      timetableVersion: catalogue.version.label,
      directions: directions.filter((direction) => direction !== null),
      variants: variantsOf(catalogue, line),
      ...(await this.sources(catalogue, line.summary.colour ? [line.summary.colour.sourceId] : [])),
    };
  }

  private async direction(
    catalogue: LineCatalogue,
    line: CatalogueLine,
    direction: 0 | 1,
  ): Promise<LineDirection | null> {
    const main = line.mains[direction];
    if (!main) return null;
    const patterns = line.directions[direction];
    const [shape, offsets, departures] = await Promise.all([
      this.shapeOf(catalogue, main),
      this.offsets(catalogue, main),
      this.departures(catalogue, patterns),
    ]);
    const trips = patterns.reduce((sum, pattern) => sum + pattern.tripsToday, 0);
    const callsAt = new Map<number, number>();
    for (const pattern of patterns) {
      for (const stop of new Set(pattern.stops)) {
        callsAt.set(stop, (callsAt.get(stop) ?? 0) + pattern.tripsToday);
      }
    }
    const arcs = shape.stopArcM?.length === main.stops.length ? shape.stopArcM : null;
    const stops = main.stops.flatMap((index, position): LineStop[] => {
      const place = catalogue.places[index];
      if (!place) return [];
      const offset = offsets.get(position);
      return [
        {
          ...placeRef(place),
          lon: place.lon,
          lat: place.lat,
          distanceM: arcs === null ? null : Math.round(arcs[position] ?? 0),
          arrivalOffsetS: position === 0 ? null : (offset?.arrival ?? null),
          departureOffsetS: position === main.stops.length - 1 ? null : (offset?.departure ?? null),
          share: trips === 0 ? null : Math.min(1, (callsAt.get(index) ?? 0) / trips),
        },
      ];
    });
    const first = stops[0];
    const last = stops.at(-1);
    if (!first || !last || stops.length < 2) return null;
    const busiest = main.stops
      .slice(0, -1)
      .reduce((best, stop) => ((callsAt.get(stop) ?? 0) > (callsAt.get(best) ?? 0) ? stop : best));
    const at = (seconds: number | null) =>
      seconds === null
        ? null
        : new Date(serviceInstant(catalogue.serviceDate, seconds)).toISOString();
    const ends = patterns.flatMap(({ firstDepartureS }) => firstDepartureS ?? []);
    const lasts = patterns.flatMap(({ lastDepartureS }) => lastDepartureS ?? []);
    return {
      direction,
      from: { stopPlaceId: first.stopPlaceId, name: first.name },
      to: { stopPlaceId: last.stopPlaceId, name: last.name },
      tripsToday: trips,
      firstDeparture: at(ends.length > 0 ? Math.min(...ends) : null),
      lastDeparture: at(lasts.length > 0 ? Math.max(...lasts) : null),
      headwayMinutes: medianHeadway(departures.get(catalogue.places[busiest]?.id ?? "") ?? []),
      stops,
      lengthM: shape.lengthM === null ? null : Math.round(shape.lengthM),
      geometry: { kind: shape.kind, coordinates: shape.coordinates },
    };
  }

  /** Seconds after the first departure per stop, of the pattern's most frequent timing. */
  private async offsets(
    catalogue: LineCatalogue,
    main: RoutePattern,
  ): Promise<ReadonlyMap<number, { arrival: number | null; departure: number | null }>> {
    const result = await sql<{
      stop_index: number;
      arrival: number | null;
      departure: number | null;
    }>`
      SELECT st.stop_index,
             (percentile_disc(0.5) WITHIN GROUP (ORDER BY st.arrival_s - t.first_departure_s))::int AS arrival,
             (percentile_disc(0.5) WITHIN GROUP (ORDER BY st.departure_s - t.first_departure_s))::int AS departure
        FROM trip t
        JOIN stop_time st ON st.feed_version_id = t.feed_version_id AND st.trip_key = t.trip_key
       WHERE t.feed_version_id = ${catalogue.version.id} AND t.trip_pattern_id = ${main.patternId}::uuid
         AND t.route_key = ${main.routeKey}
       GROUP BY st.stop_index`.execute(this.timetable.db);
    const offset = (value: number | null) => (value === null ? null : Math.max(0, value));
    return new Map(
      result.rows.map((row) => [
        row.stop_index,
        { arrival: offset(row.arrival), departure: offset(row.departure) },
      ]),
    );
  }

  /** The departures of the service day per stop place, in seconds. */
  private async departures(
    catalogue: LineCatalogue,
    patterns: readonly RoutePattern[],
  ): Promise<ReadonlyMap<string, readonly number[]>> {
    const version = catalogue.version.id;
    const result = await sql<{ place: string; times: number[] }>`
      SELECT sp.stop_place_id::text AS place, array_agg(st.departure_s) AS times
        FROM unnest(${patterns.map(({ patternId }) => patternId)}::uuid[],
                    ${patterns.map(({ routeKey }) => routeKey)}::text[]) AS w (pattern, route)
        JOIN trip t ON t.feed_version_id = ${version} AND t.trip_pattern_id = w.pattern AND t.route_key = w.route
        JOIN service_calendar c ON c.feed_version_id = ${version} AND c.service_key = t.service_key
        LEFT JOIN service_calendar_date x ON x.feed_version_id = ${version} AND x.service_key = t.service_key
         AND x.service_date = ${catalogue.serviceDate}::date
        JOIN stop_time st ON st.feed_version_id = ${version} AND st.trip_key = t.trip_key
        JOIN trip_pattern_stop tps ON tps.feed_version_id = ${version} AND tps.trip_pattern_id = t.trip_pattern_id
         AND tps.stop_index = st.stop_index
        JOIN stop_point sp ON sp.stop_point_id = tps.stop_point_id
       WHERE ${runsOn(catalogue.serviceDate)} AND st.departure_s IS NOT NULL
       GROUP BY sp.stop_place_id`.execute(this.timetable.db);
    return new Map(result.rows.map((row) => [row.place, row.times]));
  }
}

function variantOf(
  catalogue: LineCatalogue,
  main: RoutePattern,
  direction: 0 | 1,
  pattern: RoutePattern,
): LineVariant | null {
  const from = catalogue.places[pattern.stops[0] ?? -1];
  const to = catalogue.places[pattern.stops.at(-1) ?? -1];
  if (!from || !to) return null;
  const others = [...new Set(pattern.stops)].filter((stop) => !main.stops.includes(stop));
  return {
    direction,
    from: placeRef(from),
    to: placeRef(to),
    stops: pattern.stops.length,
    tripsToday: pattern.tripsToday,
    otherStops: others.flatMap((stop) => catalogue.places[stop] ?? []).map(placeRef),
  };
}

/** The runs of the day with other stops or ends than the direction's main run, most trips first. */
export function variantsOf(catalogue: LineCatalogue, line: CatalogueLine): LineVariant[] {
  const variants = new Map<string, LineVariant>();
  for (const direction of [0, 1] as const) {
    const main = line.mains[direction];
    if (!main) continue;
    const mainStops = main.stops.join(",");
    for (const pattern of line.directions[direction]) {
      const stops = pattern.stops.join(",");
      if (pattern.tripsToday === 0 || stops === mainStops) continue;
      const variant = variantOf(catalogue, main, direction, pattern);
      if (!variant) continue;
      const before = variants.get(`${direction}:${stops}`)?.tripsToday ?? 0;
      variants.set(`${direction}:${stops}`, {
        ...variant,
        tripsToday: variant.tripsToday + before,
      });
    }
  }
  return [...variants.values()].sort((a, b) => b.tripsToday - a.tripsToday).slice(0, VARIANTS_MAX);
}
