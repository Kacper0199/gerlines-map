import { LINE_TRIPS_MAX, type LineProfile, type LineTrips } from "@gerlines/schema/line-runs";
import type { SectionFastest } from "@gerlines/schema/section-speed";
import { serviceDayReference } from "@gerlines/schema/service-day";
import { type DayTrip, type DayTrips, tripForecasts, tripsOf } from "../boards/day-trips.ts";
import { Memo, type TimetableReader } from "../boards/timetable.ts";
import type { CatalogueLine, LineCatalogue } from "./catalogue.ts";
import { PROFILE_LIMITS, pairsOf, profileDirection, profileSpan, readProfile } from "./profile.ts";
import { readSectionRuns, sectionFastest, sectionSpan } from "./section-fastest.ts";
import type { LineShape, LinesService } from "./service.ts";
import { axisOf, lineTripOf, readStopTimes } from "./trips.ts";

const MINUTE_MS = 60_000;
const PROFILE_TTL_MS = 10 * MINUTE_MS;
const ANSWERS_MAX = 200;
const TRIP_ANSWERS_MAX = 40;
const SECTION_ANSWERS_MAX = 1000;

const NO_SHAPE: LineShape = { kind: "none", coordinates: [], lengthM: null, stopArcM: null };

/** The profile per section and the trips of the day of one line, for the side-on view and the time-distance diagram. */
export class LineRunsService {
  private readonly timetable: TimetableReader;
  private readonly lines: LinesService;
  private readonly days: DayTrips;
  private readonly profiles: Memo<LineProfile>;
  private readonly answers: Memo<LineTrips>;
  private readonly sections: Memo<SectionFastest>;

  constructor(deps: {
    readonly timetable: TimetableReader;
    readonly lines: LinesService;
    readonly days: DayTrips;
    readonly elapsed?: () => number;
  }) {
    this.timetable = deps.timetable;
    this.lines = deps.lines;
    this.days = deps.days;
    this.profiles = new Memo(ANSWERS_MAX, deps.elapsed);
    this.answers = new Memo(TRIP_ANSWERS_MAX, deps.elapsed);
    this.sections = new Memo(SECTION_ANSWERS_MAX, deps.elapsed);
  }

  async profile(
    atMs: number,
    id: string,
    days: number,
    hours: boolean,
  ): Promise<LineProfile | null> {
    const found = await this.lines.find(atMs, id);
    if (!found) return null;
    const { catalogue, line } = found;
    const quarter = Math.floor(atMs / (15 * MINUTE_MS)) * 15 * MINUTE_MS;
    const key = [catalogue.version.id, line.summary.id, quarter, days, hours].join(":");
    const answer = await this.profiles.get(key, PROFILE_TTL_MS, () =>
      this.buildProfile(catalogue, line, quarter, days, hours),
    );
    return { ...answer, at: new Date(atMs).toISOString() };
  }

  private async buildProfile(
    catalogue: LineCatalogue,
    line: CatalogueLine,
    atMs: number,
    days: number,
    hours: boolean,
  ): Promise<LineProfile> {
    const span = profileSpan(catalogue.serviceDate, days);
    const [reads, ...shapes] = await Promise.all([
      readProfile(
        this.timetable.db,
        line,
        pairsOf(catalogue, line),
        { ...span, at: new Date(atMs) },
        hours,
      ),
      ...line.mains.map((main) => (main ? this.lines.shapeOf(catalogue, main) : NO_SHAPE)),
    ]);
    const directions = ([0, 1] as const).flatMap(
      (direction) =>
        profileDirection(
          catalogue,
          line,
          direction,
          shapes[direction] ?? NO_SHAPE,
          reads.rows,
          hours,
        ) ?? [],
    );
    return {
      lineId: line.summary.id,
      name: line.summary.name,
      at: new Date(atMs).toISOString(),
      days: { ...span, requested: days, observed: reads.days },
      ...PROFILE_LIMITS,
      directions,
      ...(await this.lines.sources(
        catalogue,
        [],
        reads.sourceIds.map((source) => ({ id: source, role: "observations" as const, ...span })),
      )),
    };
  }

  /** How fast trains were recorded between two neighbouring stops, as known at the quarter hour before `atMs`. */
  async fastest(atMs: number, from: string, to: string): Promise<SectionFastest> {
    const quarter = Math.floor(atMs / (15 * MINUTE_MS)) * 15 * MINUTE_MS;
    const answer = await this.sections.get([from, to, quarter].join(":"), PROFILE_TTL_MS, () =>
      this.buildFastest({ from, to }, quarter),
    );
    return { ...answer, at: new Date(atMs).toISOString() };
  }

  private async buildFastest(
    section: { readonly from: string; readonly to: string },
    atMs: number,
  ): Promise<SectionFastest> {
    const catalogue = await this.lines.catalogueAt(atMs);
    const span = sectionSpan(catalogue.serviceDate);
    const read = await readSectionRuns(this.timetable.db, section.from, section.to, {
      ...span,
      at: new Date(atMs),
    });
    return {
      ...sectionFastest(section, atMs, span, read),
      ...(await this.lines.sources(
        catalogue,
        [],
        read.sourceIds.map((id) => ({ id, role: "observations" as const, ...span })),
      )),
    };
  }

  async trips(atMs: number, id: string): Promise<LineTrips | null> {
    const found = await this.lines.find(atMs, id);
    if (!found) return null;
    const { catalogue, line } = found;
    const minute = Math.floor(atMs / MINUTE_MS) * MINUTE_MS;
    const key = [catalogue.version.id, line.summary.id, minute].join(":");
    return this.answers.get(key, MINUTE_MS, () => this.buildTrips(catalogue, line, minute));
  }

  private async buildTrips(
    catalogue: LineCatalogue,
    line: CatalogueLine,
    atMs: number,
  ): Promise<LineTrips> {
    const { serviceDate, version } = catalogue;
    const directions = new Map(
      line.directions.flatMap((patterns, direction) =>
        patterns.map((pattern) => [
          `${pattern.routeKey}|${pattern.patternId}`,
          direction === 1 ? (1 as const) : (0 as const),
        ]),
      ),
    );
    const directionOf = (trip: Pick<DayTrip, "routeKey" | "patternId">) =>
      directions.get(`${trip.routeKey}|${trip.patternId}`);
    const day = await this.days.of(serviceDate);
    const all = tripsOf(
      day,
      day.rows.filter((row) => directionOf(row) !== undefined),
    ).sort((a, b) => a.departure - b.departure || (a.tripInstanceId < b.tripInstanceId ? -1 : 1));
    const trips = all.slice(0, LINE_TRIPS_MAX);
    const [times, stops, forecasts, shape] = await Promise.all([
      readStopTimes(
        this.timetable.db,
        version.id,
        trips.map(({ tripKey }) => tripKey),
      ),
      this.timetable.patternStops(trips),
      tripForecasts(this.timetable.db, trips, atMs),
      this.lines.shapeOf(catalogue, line.mains[0]),
    ]);
    const axis = axisOf(catalogue, line, shape);
    const positions = new Map(axis.axis.map((stop, index) => [stop.stopPlaceId, index]));
    const sources = new Set([...forecasts.values()].map(({ sourceId }) => sourceId));
    return {
      lineId: line.summary.id,
      name: line.summary.name,
      at: new Date(atMs).toISOString(),
      serviceDate,
      dayStart: new Date(serviceDayReference(serviceDate)).toISOString(),
      ...axis,
      total: all.length,
      trips: trips.map((trip) =>
        lineTripOf(
          {
            trip,
            direction: directionOf(trip) ?? 0,
            stops: stops.get(`${trip.version}:${trip.patternId}`) ?? [],
            times: times.get(trip.tripKey) ?? new Map(),
            forecast: forecasts.get(trip.tripInstanceId),
          },
          positions,
          serviceDate,
          atMs,
        ),
      ),
      ...(await this.lines.sources(
        catalogue,
        [],
        [...sources].map((source) => ({
          id: source,
          role: "observations" as const,
          from: serviceDate,
          to: serviceDate,
        })),
      )),
    };
  }
}
