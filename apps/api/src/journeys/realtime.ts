import { normalizeTrainNumber } from "@gerlines/schema/ids";
import type {
  Journey,
  JourneyLeg,
  JourneyStop,
  JourneyVia,
  TransitLeg,
  WalkLeg,
} from "@gerlines/schema/journeys";
import type { AnswerSource } from "@gerlines/schema/sources";
import { type AddedTrains, addedCalls } from "../boards/added.ts";
import { type BoardCallState, boardCallAt, platformOf } from "../boards/assemble.ts";
import { sameCall } from "../boards/identity.ts";
import type { RealtimeReader } from "../boards/realtime-reader.ts";
import type { PlannedCall, TimetableReader } from "../boards/timetable.ts";
import type { SourceCatalog, SourceUse } from "../stats/source-catalog.ts";
import { legServiceDay } from "./sources.ts";

type Built = Omit<Journey, "tags">;
type Group = "long" | "regional" | "sbahn" | "other";

const GROUPS: Readonly<Partial<Record<TransitLeg["category"], Group>>> = {
  hsr: "long",
  ld: "long",
  night: "long",
  rfast: "regional",
  reg: "regional",
  sbahn: "sbahn",
};
const groupOf = (category: TransitLeg["category"]): Group => GROUPS[category] ?? "other";

export interface JourneyRealtimeDependencies {
  readonly timetable: Pick<TimetableReader, "version" | "family" | "callsOfNumbers">;
  readonly realtime: Pick<RealtimeReader, "histories">;
  readonly added?: Pick<AddedTrains, "of"> | undefined;
  readonly catalog: Pick<SourceCatalog, "block">;
}

/** The station of a stop id of the router, from the search index; null when it knows none. */
type StationOf = (stopId: string) => string | null;

export interface EnrichedJourneys<T> {
  readonly journeys: T[];
  readonly knownAt: number | null;
  readonly legs: number;
  readonly legsWithRealtime: number;
  readonly sources: AnswerSource[];
}

interface MatchedLeg {
  readonly departure: PlannedCall;
  readonly arrival: PlannedCall;
}

interface LegState {
  readonly departure: BoardCallState;
  readonly arrival: BoardCallState;
}

interface Asked {
  readonly key: string;
  readonly leg: TransitLeg;
  readonly day: string;
  readonly number: string;
  readonly from: string;
  readonly to: string;
}

const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");

function legKey(leg: TransitLeg): string {
  return [
    leg.tripId,
    leg.tripNumber,
    leg.from.stopId,
    leg.to.stopId,
    leg.scheduledDeparture,
    leg.scheduledArrival,
  ].join("|");
}

function askedOf(leg: TransitLeg, stationOf: StationOf): Asked | null {
  const number = normalizeTrainNumber(leg.tripNumber);
  const from = leg.from.stopId === null ? null : stationOf(leg.from.stopId);
  const to = leg.to.stopId === null ? null : stationOf(leg.to.stopId);
  if (number === null || from === null || to === null) return null;
  return { key: legKey(leg), leg, day: legServiceDay(leg), number, from, to };
}

/** Of several trains of one identity the leg's operator decides; where it cannot, none is taken. */
function single(found: readonly MatchedLeg[], operator: string | null): readonly MatchedLeg[] {
  if (found.length < 2) return found;
  const own = found.filter(({ departure }) => departure.train.operator?.name === operator);
  return own.length === 1 ? own : [];
}

/**
 * The calls where a leg's train is boarded and left: the trains of its service day with its number and kind that the
 * board rule (`sameCall`) finds at both stations, departure before arrival. The timetable's train first, then one a
 * feed added, which runs in place of a cancelled one.
 */
function matchesOf(
  asked: Asked,
  calls: readonly PlannedCall[],
  families: ReadonlyMap<string, ReadonlySet<string>>,
): MatchedLeg[] {
  const { leg } = asked;
  const callsAt = (station: string, end: "departure" | "arrival", scheduled: string) =>
    calls.filter(
      (call) =>
        call.serviceDate === asked.day &&
        (families.get(station)?.has(call.stopPlaceId) ?? false) &&
        sameCall(
          { trainNumber: asked.number, scheduled: Date.parse(scheduled) },
          { trainNumber: call.train.trainNumber, scheduled: call[end] },
        ),
    );
  const arrivals = callsAt(asked.to, "arrival", leg.scheduledArrival);
  const pairs = callsAt(asked.from, "departure", leg.scheduledDeparture)
    .filter((call) => call.added || groupOf(call.train.category) === groupOf(leg.category))
    .flatMap((departure) => {
      const arrival = arrivals.find(
        (call) =>
          call.tripInstanceId === departure.tripInstanceId && call.stopIndex > departure.stopIndex,
      );
      return arrival ? [{ departure, arrival }] : [];
    });
  const planned = pairs.filter(({ departure }) => !departure.added);
  const added = pairs.filter(({ departure }) => departure.added);
  return [...single(planned, leg.operator), ...single(added, leg.operator)];
}

/**
 * The product of a train the board rule did not find (its planned minutes moved between two timetables): the one every
 * train of its number and kind runs as on its service day, null when they differ.
 */
function productOfNumber(asked: Asked, calls: readonly PlannedCall[]): string | null {
  const products = new Set(
    calls
      .filter(
        ({ serviceDate, train, added }) =>
          !added &&
          serviceDate === asked.day &&
          train.trainNumber === asked.number &&
          groupOf(train.category) === groupOf(asked.leg.category),
      )
      .map(({ train }) => train.productName),
  );
  return products.size === 1 ? ([...products][0] ?? null) : null;
}

const isCancelled = ({ departure, arrival }: LegState) =>
  departure.state.cancelled || arrival.state.cancelled;

const knownTimes = ({ departure, arrival }: LegState): number[] =>
  [departure, arrival].flatMap(({ state }) =>
    state.sourceId === null || state.knownAt === null ? [] : [state.knownAt],
  );

function stopAt(stop: JourneyStop, call: BoardCallState, time: string): JourneyStop {
  const { scheduled, actual, changed } = platformOf(call);
  const planned = scheduled ?? stop.scheduledTrack;
  return {
    ...stop,
    time,
    track: actual ?? planned,
    scheduledTrack: changed === false ? actual : planned,
    cancelled: call.state.cancelled,
  };
}

/** A leg's train as the timetable of the day knows it: product and run, no realtime. */
function namedLeg(leg: TransitLeg, { plan }: BoardCallState): TransitLeg {
  const run = plan.run && {
    tripInstanceId: plan.tripInstanceId,
    departure: iso(plan.run.departure),
    arrival: iso(plan.run.arrival),
  };
  return {
    ...leg,
    product: plan.train.productName ?? leg.product ?? null,
    run: leg.run ?? run ?? null,
    live: null,
  };
}

function enrichedLeg(leg: TransitLeg, held: LegState, at: number): TransitLeg {
  const { departure, arrival } = held;
  const named = namedLeg(leg, departure);
  const sourceId = departure.state.sourceId ?? arrival.state.sourceId;
  if (sourceId === null) return named;
  const knownAt = Math.max(...knownTimes(held));
  const cancelled = isCancelled(held);
  const departs =
    cancelled || departure.predicted === null ? leg.scheduledDeparture : iso(departure.predicted);
  const arrives =
    cancelled || arrival.predicted === null ? leg.scheduledArrival : iso(arrival.predicted);
  return {
    ...named,
    realtime: true,
    live: {
      tripInstanceId: departure.plan.tripInstanceId,
      serviceDate: departure.plan.serviceDate,
      sourceId,
      knownAt: new Date(knownAt).toISOString(),
      ageSeconds: Math.max(0, Math.round((at - knownAt) / 1000)),
      departureDelayS: cancelled ? null : departure.delayS,
      arrivalDelayS: cancelled ? null : arrival.delayS,
    },
    cancelled,
    from: stopAt(leg.from, departure, departs),
    to: stopAt(leg.to, arrival, arrives),
    departure: departs,
    arrival: arrives,
    durationS: Math.max(0, (Date.parse(arrives) - Date.parse(departs)) / 1000),
  };
}

/** How far the train beside a walk has moved: its arrival before the walk, else its departure after it. */
function walkShift(legs: readonly JourneyLeg[], old: readonly JourneyLeg[], index: number): number {
  const follows = legs[index - 1]?.kind === "transit";
  const end = follows ? "arrival" : "departure";
  const side = follows ? index - 1 : index + 1;
  const moved = legs[side];
  const before = old[side];
  return moved && before ? Date.parse(moved[end]) - Date.parse(before[end]) : 0;
}

function later(time: string, shift: number): string {
  return iso(Date.parse(time) + shift);
}

function movedWalk(walk: WalkLeg, shift: number): WalkLeg {
  const end = (stop: WalkLeg["from"]) =>
    stop.time === null ? stop : { ...stop, time: later(stop.time, shift) };
  return {
    ...walk,
    from: end(walk.from),
    to: end(walk.to),
    departure: later(walk.departure, shift),
    arrival: later(walk.arrival, shift),
  };
}

/**
 * The visit of a via stop between two legs, with the times those legs have now. A visit inside a train keeps its
 * planned times: a leg knows the delay at its two ends only.
 */
function movedVisit(
  visit: JourneyVia,
  legs: readonly JourneyLeg[],
  old: readonly JourneyLeg[],
): JourneyVia {
  if (visit.inTrain !== false || visit.arrival === null || visit.departure === null) return visit;
  const moved = (end: "arrival" | "departure", time: string) =>
    legs[old.findIndex((leg) => Date.parse(leg[end]) === Date.parse(time))]?.[end] ?? time;
  const arrival = moved("arrival", visit.arrival);
  const departure = moved("departure", visit.departure);
  const stayS = Math.round((Date.parse(departure) - Date.parse(arrival)) / 1000);
  return { ...visit, arrival, departure, stayS };
}

interface Read {
  readonly states: Map<string, LegState>;
  /** Products of the legs no call was found for. */
  readonly products: Map<string, string>;
}

function enrichedJourney<T extends Built>(journey: T, { states, products }: Read, at: number): T {
  const trains = journey.legs.map((leg): JourneyLeg => {
    if (leg.kind === "walk") return leg;
    const held = states.get(legKey(leg));
    const next = held ? enrichedLeg(leg, held, at) : { ...leg, live: null };
    return { ...next, product: next.product ?? products.get(legKey(leg)) ?? null };
  });
  const legs = trains.map((leg, index): JourneyLeg => {
    if (leg.kind !== "walk") return leg;
    const shift = walkShift(trains, journey.legs, index);
    return shift === 0 ? leg : movedWalk(leg, shift);
  });
  const departure = legs[0]?.departure ?? journey.departure;
  const arrival = legs.at(-1)?.arrival ?? journey.arrival;
  const durationS = Math.max(0, (Date.parse(arrival) - Date.parse(departure)) / 1000);
  const via = journey.via?.map((visit) => movedVisit(visit, legs, journey.legs));
  return { ...journey, legs, departure, arrival, durationS, ...(via ? { via } : {}) };
}

function sourceUses(states: readonly LegState[]): SourceUse[] {
  const days = new Map<string, string[]>();
  for (const { state, plan } of states.flatMap(({ departure, arrival }) => [departure, arrival])) {
    if (state.sourceId === null) continue;
    days.set(state.sourceId, [...(days.get(state.sourceId) ?? []), plan.serviceDate]);
  }
  return [...days].map(([id, dates]) => {
    const sorted = [...dates].sort();
    return { id, role: "observations", from: sorted[0] ?? null, to: sorted.at(-1) ?? null };
  });
}

/**
 * Puts the recorded realtime known at an instant on the legs of a journeys answer. The router plans on the timetable
 * alone; each leg is joined to the trip instance of its service day by the identity the boards use, all legs in one
 * timetable read per service day. A leg without a match keeps its timetable times and `live: null`.
 */
export class JourneyRealtime {
  private readonly deps: JourneyRealtimeDependencies;

  constructor(deps: JourneyRealtimeDependencies) {
    this.deps = deps;
  }

  async enrich<T extends Built>(
    journeys: readonly T[],
    at: number,
    stationOf: StationOf,
  ): Promise<EnrichedJourneys<T>> {
    const legs = new Map<string, TransitLeg>();
    for (const leg of journeys.flatMap((journey) => journey.legs)) {
      if (leg.kind === "transit") legs.set(legKey(leg), leg);
    }
    const asked = [...legs.values()].flatMap((leg) => askedOf(leg, stationOf) ?? []);
    const read = await this.read(asked, at);
    const known = [...read.states.values()].filter((state) => knownTimes(state).length > 0);
    const uses = sourceUses(known);
    return {
      journeys: journeys.map((journey) => enrichedJourney(journey, read, at)),
      knownAt: known.length === 0 ? null : Math.max(...known.flatMap(knownTimes)),
      legs: legs.size,
      legsWithRealtime: known.length,
      sources: uses.length === 0 ? [] : await this.deps.catalog.block(uses),
    };
  }

  private async read(asked: readonly Asked[], at: number): Promise<Read> {
    const states = new Map<string, LegState>();
    const days = [...new Set(asked.map(({ day }) => day))];
    const [families, perDay] = await Promise.all([
      this.familiesOf(asked),
      Promise.all(days.map((day) => this.callsOf(day, asked))),
    ]);
    const calls = perDay.flat();
    const products = new Map(
      asked.flatMap((one) => {
        const product = productOfNumber(one, calls);
        return product === null ? [] : [[one.key, product] as const];
      }),
    );
    const matched = asked.map((one) => ({ key: one.key, found: matchesOf(one, calls, families) }));
    const wanted = [
      ...new Set(matched.flatMap(({ found }) => found.flatMap((pair) => Object.values(pair)))),
    ] as PlannedCall[];
    if (wanted.length === 0) return { states, products };
    const times = wanted.flatMap((call) => call.departure ?? call.arrival ?? []);
    const histories = await this.deps.realtime.histories(
      wanted,
      Math.min(...times),
      Math.max(...times) + 1,
    );
    const historyOf = new Map(wanted.map((call, index) => [call, histories[index]]));
    const stateOf = (plan: PlannedCall, direction: "departures" | "arrivals") => {
      const history = historyOf.get(plan);
      return history ? boardCallAt({ plan, history }, direction, at) : null;
    };
    for (const { key, found } of matched) {
      const options = found.flatMap((pair) => {
        const departure = stateOf(pair.departure, "departures");
        const arrival = stateOf(pair.arrival, "arrivals");
        return departure && arrival ? [{ departure, arrival }] : [];
      });
      const state = options.find((option) => !isCancelled(option)) ?? options[0];
      if (state) states.set(key, state);
    }
    return { states, products };
  }

  private async callsOf(day: string, asked: readonly Asked[]): Promise<PlannedCall[]> {
    const numbers = [...new Set(asked.flatMap((one) => (one.day === day ? [one.number] : [])))];
    const [planned, added] = await Promise.all([
      this.deps.timetable.callsOfNumbers(day, numbers),
      this.deps.added?.of(day) ?? [],
    ]);
    const extra = added.filter(({ trainNumber }) => numbers.includes(trainNumber ?? ""));
    const places = new Set(extra.flatMap(({ stops }) => stops.map((stop) => stop.stopPlaceId)));
    return [...planned, ...addedCalls(extra, places).named];
  }

  private async familiesOf(
    asked: readonly Asked[],
  ): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    const dayOf = new Map(asked.flatMap(({ day, from, to }) => [from, to].map((id) => [id, day])));
    const { timetable } = this.deps;
    const families = [...dayOf].map(async ([station, day]) => {
      const version = await timetable.version(day);
      const family = await timetable.family(version.id, station);
      return [station, new Set(family?.stopPlaceIds ?? [station])] as const;
    });
    return new Map(await Promise.all(families));
  }
}
