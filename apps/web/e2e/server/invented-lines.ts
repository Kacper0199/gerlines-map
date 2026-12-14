import {
  LineProfile,
  type LineTrip,
  type LineTripCall,
  LineTrips,
  type ProfileSection,
} from "@gerlines/schema/line-runs";
import {
  LineDetail,
  type LineDirection,
  type LineStop,
  type LineSummary,
  LinesAnswer,
} from "@gerlines/schema/lines";
import { type RunningTrain, RunningTrains, StationsAnswer } from "@gerlines/schema/pickers";
import type { SearchResult } from "@gerlines/schema/search";
import {
  atOf,
  BEISPIELHEIM,
  DAY,
  INVENTED_STATION,
  iso,
  LONG_END,
  LONG_OPERATOR,
  LONG_STATION,
  RECORDED_TRAIN,
  renamed,
  TESTHAUSEN,
  VERSION,
} from "./invented-places.ts";

/**
 * Two made-up lines, their runs and the lists of the pickers. RE 99 has a track, figures and a run every hour each
 * way; S 99 has neither a track nor figures, the case the line view has to say in words.
 */
const HERE = { stopPlaceId: INVENTED_STATION.id, name: INVENTED_STATION.name };
const BEISPIELBAHN = { id: "beispielbahn", name: "Beispielbahn" } as const;

const STOPS = [
  { ...BEISPIELHEIM, lon: 8.7, lat: 50.12, metres: 0, trains: 40 },
  {
    ...HERE,
    lon: INVENTED_STATION.lon,
    lat: INVENTED_STATION.lat,
    metres: 6176,
    trains: 120,
  },
  { ...TESTHAUSEN, lon: 8.82, lat: 50.2, metres: 12_352, trains: 60 },
] as const;
const LENGTH_M = STOPS[2].metres;
const RUNS = 34;

const RE99: LineSummary = {
  id: "re99.beispielbahn",
  name: "RE 99",
  rawName: "RE99",
  productName: "RE",
  category: "rfast",
  foreign: false,
  operators: [{ ...BEISPIELBAHN, tripsToday: RUNS }],
  termini: [BEISPIELHEIM, TESTHAUSEN],
  lands: ["DE-HE"],
  colour: null,
  stops: STOPS.length,
  lengthKm: LENGTH_M / 1000,
  tripsToday: RUNS,
  firstDeparture: "2026-10-25T04:50:00Z",
  lastArrival: "2026-10-25T21:10:00Z",
  bbox: [8.7, 50.12, 8.82, 50.2],
};

const S99: LineSummary = {
  ...RE99,
  id: "s99.beispielbahn",
  name: "S 99",
  rawName: "S99",
  productName: "S",
  category: "sbahn",
  lengthKm: null,
};

const LINES = [RE99, S99] as const;

const lineHead = (url: URL) => ({
  at: iso(atOf(url)),
  serviceDate: DAY,
  timetableVersion: VERSION,
  sources: [],
});

const squeezed = (text: string | null) => (text ?? "").toLowerCase().replaceAll(/\s/g, "");

function lines(url: URL): unknown {
  const q = squeezed(url.searchParams.get("q"));
  const category = url.searchParams.get("category");
  const named = LINES.filter(({ rawName }) => squeezed(rawName).includes(q));
  const found = named.filter((line) => category === null || line.category === category);
  return LinesAnswer.parse({
    ...lineHead(url),
    total: found.length,
    lines: found.slice(0, Number(url.searchParams.get("limit") ?? 50)),
    nextCursor: null,
    facets: {
      categories: named.map((line) => ({ category: line.category, lines: 1 })),
      lands: [{ land: "DE-HE", lines: found.length }],
      operators: [{ ...BEISPIELBAHN, lines: found.length }],
    },
  });
}

/** The direction's stops in running order; the second direction is the first one read backwards. */
function directionOf(id: 0 | 1, measured: boolean): LineDirection {
  const order = id === 0 ? STOPS : STOPS.toReversed();
  const stops: LineStop[] = order.map(({ stopPlaceId, name, lon, lat, metres }, index) => ({
    stopPlaceId,
    name,
    lon,
    lat,
    distanceM: measured ? (id === 0 ? metres : LENGTH_M - metres) : null,
    arrivalOffsetS: index === 0 ? null : index * 600,
    departureOffsetS: index === order.length - 1 ? null : index * 660,
    share: 1,
  }));
  return {
    direction: id,
    from: id === 0 ? BEISPIELHEIM : TESTHAUSEN,
    to: id === 0 ? TESTHAUSEN : BEISPIELHEIM,
    tripsToday: RUNS / 2,
    firstDeparture: "2026-10-25T04:50:00Z",
    lastDeparture: "2026-10-25T20:50:00Z",
    headwayMinutes: 60,
    stops,
    lengthM: measured ? LENGTH_M : null,
    geometry: measured
      ? { kind: "measured", coordinates: order.map(({ lon, lat }) => [lon, lat]) }
      : { kind: "none", coordinates: [] },
  };
}

function lineDetail(line: LineSummary, url: URL): unknown {
  const measured = line.lengthKm !== null;
  return LineDetail.parse({
    ...lineHead(url),
    line,
    directions: [directionOf(0, measured), directionOf(1, measured)],
    variants: [],
  });
}

const FIGURES = {
  status: "known",
  runs: 99,
  medianChangeS: 60,
  p90ChangeS: 240,
  losingShare: 0.25,
  gainingShare: 0.1,
  meanChangeS: 54,
  medianDelayS: 120,
  speed: { scheduledKmh: 99, observedKmh: 77 },
} as const;
const NO_FIGURES = {
  status: "no_runs",
  runs: 0,
  medianChangeS: null,
  p90ChangeS: null,
  losingShare: null,
  gainingShare: null,
  meanChangeS: null,
  medianDelayS: null,
  speed: { scheduledKmh: null, observedKmh: null },
} as const;

function sectionsOf(way: LineDirection, known: boolean): ProfileSection[] {
  return way.stops.slice(1).map((to, index) => {
    const from = way.stops[index] as LineStop;
    return {
      index,
      from: { stopPlaceId: from.stopPlaceId, name: from.name },
      to: { stopPlaceId: to.stopPlaceId, name: to.name },
      fromM: from.distanceM,
      toM: to.distanceM,
      ...(known ? FIGURES : NO_FIGURES),
    };
  });
}

function lineProfile(line: LineSummary, url: URL): unknown {
  const known = line.lengthKm !== null;
  return LineProfile.parse({
    lineId: line.id,
    name: line.name,
    at: iso(atOf(url)),
    days: { from: "2026-09-28", to: DAY, requested: 28, observed: known ? 28 : 0 },
    minRuns: 20,
    hourMinRuns: 8,
    lossSeconds: 60,
    directions: ([0, 1] as const).map((id) => {
      const way = directionOf(id, known);
      const { direction, from, to, lengthM } = way;
      return { direction, from, to, lengthM, sections: sectionsOf(way, known) };
    }),
    sources: [],
  });
}

const DAY_START = "2026-10-24T23:00:00Z";
const HOUR_S = 3600;
const FIRST_RUN_S = 5 * HOUR_S + 50 * 60;
const DELAY_S = 120;

const late = (scheduled: number | null, left: boolean) =>
  left && scheduled !== null ? scheduled + DELAY_S : null;

function callsOf(way: 0 | 1, start: number, nowS: number): LineTripCall[] {
  const left = start <= nowS;
  const lastStop = STOPS.length - 1;
  return STOPS.map((_, place) => {
    const arrival = place === 0 ? null : start + place * 600;
    const departure = place === lastStop ? null : start + place * 660;
    const ahead = left ? "predicted" : "none";
    return {
      stop: way === 0 ? place : lastStop - place,
      scheduledArrivalS: arrival,
      scheduledDepartureS: departure,
      arrivalS: late(arrival, left),
      departureS: late(departure, left),
      kind: start + place * 660 + DELAY_S <= nowS ? "happened" : ahead,
      cancelled: false,
    };
  });
}

/** A run every hour each way; the one towards Testhausen under way at 16:00 is the recorded train. */
function lineTrips(line: LineSummary, url: URL): unknown {
  const nowS = (atOf(url) - Date.parse(DAY_START)) / 1000;
  const trips = Array.from({ length: RUNS }, (_, index): LineTrip => {
    const way = index % 2 === 0 ? 0 : 1;
    const hour = Math.floor(index / 2);
    const recorded = line === RE99 && way === 0 && hour === 10;
    return {
      tripInstanceId: recorded
        ? RECORDED_TRAIN
        : `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      title: recorded ? "RB58" : line.rawName,
      trainNumber: recorded ? "24349" : String(99_100 + index),
      direction: way,
      cancelled: false,
      calls: callsOf(way, FIRST_RUN_S + hour * HOUR_S, nowS),
      offAxis: 0,
    };
  });
  return LineTrips.parse({
    lineId: line.id,
    name: line.name,
    at: iso(atOf(url)),
    serviceDate: DAY,
    dayStart: DAY_START,
    axis: STOPS.map(({ stopPlaceId, name, metres }) => ({ stopPlaceId, name, distanceM: metres })),
    axisKind: line === RE99 ? "measured" : "straight",
    total: trips.length,
    trips,
    sources: [],
  });
}

function runningTrain(
  id: string,
  title: string,
  trainNumber: string,
  category: RunningTrain["train"]["category"],
  delaySeconds: number,
  onMap = true,
): RunningTrain {
  return {
    train: {
      tripInstanceId: id,
      serviceDate: DAY,
      title,
      productName: null,
      line: category === "hsr" ? null : title,
      lineId: null,
      trainNumber,
      category,
      foreign: false,
      operator: BEISPIELBAHN,
    },
    origin: BEISPIELHEIM,
    destination: TESTHAUSEN,
    scheduledDeparture: "2026-10-25T14:50:00Z",
    scheduledArrival: "2026-10-25T15:10:00Z",
    delaySeconds,
    next: { ...HERE, arrival: "2026-10-25T15:02:00Z" },
    onMap,
  };
}

const RUNNING: readonly RunningTrain[] = [
  runningTrain("00000000-0000-4000-8000-00000000e2a1", "ICE 9901", "9901", "hsr", 420),
  runningTrain("00000000-0000-4000-8000-00000000e2a2", "RE99", "99004", "rfast", 1500),
  runningTrain(RECORDED_TRAIN, "RB58", "24349", "reg", 0),
  runningTrain("00000000-0000-4000-8000-00000000e2a3", "RB77", "77001", "reg", 60, false),
];

function runningTrains(url: URL): unknown {
  const q = squeezed(url.searchParams.get("q"));
  const found = RUNNING.filter(({ train }) =>
    squeezed(`${train.title}|${train.trainNumber}`).includes(q),
  );
  const byDelay = url.searchParams.get("sort") === "delay";
  return RunningTrains.parse({
    at: iso(atOf(url)),
    timetableVersion: VERSION,
    total: found.length,
    trains: byDelay
      ? found.toSorted((a, b) => (b.delaySeconds ?? 0) - (a.delaySeconds ?? 0))
      : found,
    nextCursor: null,
    facets: { categories: [], operators: [] },
    sources: [],
  });
}

function stations(url: URL): unknown {
  const q = squeezed(url.searchParams.get("q"));
  const byName = url.searchParams.get("sort") === "name";
  const found = STOPS.filter(({ name }) => squeezed(name).includes(q))
    .map(({ stopPlaceId, name, lon, lat, trains }) => ({
      id: stopPlaceId,
      name,
      lon,
      lat,
      eva: null,
      land: "DE-HE",
      tier: null,
      trains,
      longDistance: 0,
    }))
    .toSorted((a, b) => (byName ? a.name.localeCompare(b.name, "de") : b.trains - a.trains));
  return StationsAnswer.parse({
    at: iso(atOf(url)),
    serviceDate: DAY,
    timetableVersion: VERSION,
    total: found.length,
    stations: found,
    nextCursor: null,
    facets: { lands: [{ land: "DE-HE", stations: found.length }] },
    sources: [],
  });
}

/** What the search finds for the name of a made-up line. */
export function foundLines(query: string): SearchResult[] {
  return LINES.filter(({ rawName }) => squeezed(rawName) === squeezed(query)).map((line) => ({
    kind: "line",
    id: line.id,
    line: line.rawName,
    productName: line.productName,
    category: line.category,
    operator: BEISPIELBAHN.name,
    trainsToday: line.tripsToday,
    bbox: line.bbox,
  }));
}

/** RE 99 again as RE 98 of the long-named operator, through the long-named station to the long-named end. */
export const LONG_LINE_ID = `re98.${LONG_OPERATOR.id}`;
const LONG_LINE_NAMES: ReadonlyMap<string, string> = new Map([
  [RE99.id, LONG_LINE_ID],
  [RE99.name, "RE 98"],
  [RE99.rawName, "RE98"],
  [BEISPIELBAHN.id, LONG_OPERATOR.id],
  [BEISPIELBAHN.name, LONG_OPERATOR.name],
  [INVENTED_STATION.id, LONG_STATION.stopPlaceId],
  [INVENTED_STATION.name, LONG_STATION.name],
  [TESTHAUSEN.stopPlaceId, LONG_END.stopPlaceId],
  [TESTHAUSEN.name, LONG_END.name],
]);
const longLine =
  (answer: (line: LineSummary, url: URL) => unknown) =>
  (url: URL): unknown =>
    renamed(answer(RE99, url), LONG_LINE_NAMES);

export const LINE_ROUTES: Readonly<Record<string, (url: URL) => unknown>> = {
  [`/api/v1/lines/${LONG_LINE_ID}`]: longLine(lineDetail),
  [`/api/v1/lines/${LONG_LINE_ID}/profile`]: longLine(lineProfile),
  [`/api/v1/lines/${LONG_LINE_ID}/trips`]: longLine(lineTrips),
  "/api/v1/lines": lines,
  "/api/v1/trains/running": runningTrains,
  "/api/v1/stations": stations,
  ...Object.fromEntries(
    LINES.flatMap((line) => [
      [`/api/v1/lines/${line.id}`, (url: URL) => lineDetail(line, url)],
      [`/api/v1/lines/${line.id}/profile`, (url: URL) => lineProfile(line, url)],
      [`/api/v1/lines/${line.id}/trips`, (url: URL) => lineTrips(line, url)],
    ]),
  ),
};
