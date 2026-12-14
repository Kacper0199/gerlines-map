import { readFileSync } from "node:fs";
import {
  ASSISTANT_PATHS,
  type AssistantChunk,
  Capabilities,
  LOCALES,
} from "@gerlines/assistant-contract";
import { EXAMPLES, type ExampleStream, withActions } from "@gerlines/assistant-contract/examples";
import { DAY_RIBBON_PATH, DayRibbon } from "@gerlines/schema/day-ribbon";
import { ForecastModels, WeatherDelay } from "@gerlines/schema/forecasts";
import { MapStations, MapWarnings, MapWeather, MapWorks } from "@gerlines/schema/map-data";
import { DisruptionDuration, NetworkOutlook, TransferSuccess } from "@gerlines/schema/outlooks";
import { REACH_PATH, ReachResponse, reachDeparture } from "@gerlines/schema/reach";
import { SearchResponse, SearchStation } from "@gerlines/schema/search";
import {
  StationFacilities,
  StationForecast,
  StationNotices,
  StationWarnings,
  StationWeather,
  TrainNotices,
} from "@gerlines/schema/signals";
import { StationBoard, type StationBoardRow } from "@gerlines/schema/station-board";
import { StatsNetwork, StatsRhythm, StatsStation, StatsStations } from "@gerlines/schema/stats";
import { HOUR_STARTS, HOURS_REVISION } from "./empty-hours.ts";
import { foundLines, LINE_ROUTES } from "./invented-lines.ts";
import {
  atOf,
  BEISPIELHEIM,
  CREDIT,
  DAY,
  INVENTED_STATION,
  iso,
  LONG_END,
  LONG_OPERATOR,
  LONG_STATION,
  MADE_AT,
  RECORDED_TRAIN,
  renamed,
  TESTHAUSEN,
  VERSION,
} from "./invented-places.ts";

export { INVENTED_STATION };

/**
 * Answers made up for the tests: a station, its trains, its signals and the map layers around it. Nothing here is
 * recorded and nothing states a fact about a real place, with two exceptions: one row of the board carries the id of
 * the recorded regional train, so a click can open it, and the network statistics and the outlooks are the fixtures of src/stats and src/outlook. Every answer is parsed by the API's own schema before it is sent, so
 * a fixture that no longer fits the contract fails its test.
 */

const WARNING_ID = "00000000-0000-4000-8000-00000000e2e4";
const EXAMPLE_STATION = "6f1d8a52-0c5e-4b7a-8f0e-2d9b6a4c3e21";
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const hourOf = (ms: number) => Math.floor(ms / HOUR_MS) * HOUR_MS;

const licence = { id: "CC0-1.0", url: "https://creativecommons.org/publicdomain/zero/1.0/" };
const signalSource = {
  id: "invented",
  name: CREDIT,
  licence,
  attribution: CREDIT,
  link: null,
  display: "show",
  newestKnownAt: MADE_AT,
} as const;
const coverage = {
  filledBy: "live",
  live: true,
  from: "2026-10-01T00:00:00Z",
  to: "2026-10-31T00:00:00Z",
  covered: true,
  reason: null,
} as const;
const signalStation = { id: INVENTED_STATION.id, name: INVENTED_STATION.name, eva: null };

const warning = {
  id: WARNING_ID,
  feed: "dwd_cap",
  sourceId: "invented",
  display: "show",
  messageType: "Alert",
  issuer: null,
  eventCode: "51",
  eventGroups: ["WIND"],
  severity: "Moderate",
  urgency: "Immediate",
  certainty: "Likely",
  sentAt: "2026-10-25T12:00:00Z",
  validFrom: "2026-10-25T13:00:00Z",
  validTo: "2026-10-25T20:00:00Z",
  knownAt: "2026-10-25T12:00:00Z",
  sourceLine: CREDIT,
  texts: [
    {
      language: "de-DE",
      event: "TESTBÖEN",
      headline: "Erfundene Warnung vor Testböen in Musterstadt",
      description: "Dieser Text ist für einen Test erfunden.",
      instruction: null,
      senderName: null,
      web: null,
      sourceLine: CREDIT,
      sourceUpdatedAt: null,
      knownAt: "2026-10-25T12:00:00Z",
    },
  ],
} as const;
const warnedArea = {
  type: "MultiPolygon",
  coordinates: [
    [
      [
        [8.7, 50.12],
        [8.82, 50.12],
        [8.82, 50.2],
        [8.7, 50.2],
        [8.7, 50.12],
      ],
    ],
  ],
};

const searchStation: SearchStation = {
  kind: "station",
  id: INVENTED_STATION.id,
  name: INVENTED_STATION.name,
  lon: INVENTED_STATION.lon,
  lat: INVENTED_STATION.lat,
  eva: null,
  dhid: null,
  stopId: "invented:musterstadt",
  lines: ["RE99", "S99"],
  linesOmitted: 0,
  trainsToday: 120,
};

interface Run {
  readonly minute: number;
  /** Minutes late; null without realtime. */
  readonly delay: number | null;
  readonly title: string;
  readonly number: string;
  readonly category: StationBoardRow["train"]["category"];
  readonly track: string;
  readonly changedTrack?: string;
  readonly cancelled?: boolean;
  readonly causes?: string[];
  readonly recorded?: boolean;
}

const RUNS: readonly Run[] = [
  {
    minute: 4,
    delay: 0,
    title: "RB58",
    number: "24349",
    category: "reg",
    track: "1",
    recorded: true,
  },
  {
    minute: 9,
    delay: 7,
    title: "ICE 9901",
    number: "9901",
    category: "hsr",
    track: "3",
    causes: ["infrastructure.signal"],
  },
  {
    minute: 16,
    delay: 2,
    title: "RE99",
    number: "99002",
    category: "rfast",
    track: "2",
    changedTrack: "4",
  },
  {
    minute: 23,
    delay: 0,
    title: "S99",
    number: "99003",
    category: "sbahn",
    track: "5",
    cancelled: true,
  },
  { minute: 41, delay: null, title: "RE99", number: "99004", category: "rfast", track: "2" },
];

function timing(run: Run, scheduled: number) {
  if (run.cancelled || run.delay === null) {
    return {
      predictedTime: null,
      timeKind: "none",
      delaySeconds: null,
      sourceId: null,
      knownAt: null,
    } as const;
  }
  return {
    predictedTime: iso(scheduled + run.delay * MINUTE_MS),
    timeKind: "predicted",
    delaySeconds: run.delay * 60,
    sourceId: "invented",
    knownAt: MADE_AT,
  } as const;
}

function boardRow(run: Run, index: number, hour: number): StationBoardRow {
  const scheduled = hour + run.minute * MINUTE_MS;
  const invented = `00000000-0000-4000-8000-${String(hour / HOUR_MS).padStart(10, "0")}0${index}`;
  const trip = run.recorded && iso(hour) === "2026-10-25T15:00:00.000Z" ? RECORDED_TRAIN : invented;
  return {
    key: `${trip}:1`,
    train: {
      tripInstanceId: trip,
      serviceDate: DAY,
      title: run.title,
      productName: null,
      line: run.category === "hsr" ? null : run.title,
      lineId: null,
      trainNumber: run.number,
      category: run.category,
      foreign: false,
      operator: { id: "beispielbahn", name: "Beispielbahn" },
    },
    stopIndex: 1,
    stopPlaceId: INVENTED_STATION.id,
    scheduledTime: iso(scheduled),
    ...timing(run, scheduled),
    platform: {
      scheduled: run.track,
      actual: run.changedTrack ?? null,
      changed: run.changedTrack ? true : null,
    },
    state: run.cancelled ? "cancelled" : run.changedTrack ? "changed" : "scheduled",
    cancelledScope: run.cancelled ? "run" : null,
    end: index % 2 === 0 ? BEISPIELHEIM : TESTHAUSEN,
    plannedEnd: null,
    via: [{ ...TESTHAUSEN, state: "scheduled" }],
    causes: run.causes ?? [],
  };
}

/** The same trains every hour, each at its own minute; arrivals leave out the first one, which starts here. */
function board(url: URL): unknown {
  const at = atOf(url);
  const direction = url.searchParams.get("direction") === "arrivals" ? "arrivals" : "departures";
  const minutes = Number(url.searchParams.get("minutes") ?? 60);
  const from = Date.parse(url.searchParams.get("from") ?? iso(at));
  const to = from + minutes * MINUTE_MS;
  const runs = direction === "departures" ? RUNS : RUNS.slice(1);
  const rows: StationBoardRow[] = [];
  for (let hour = hourOf(from); hour < to; hour += HOUR_MS) {
    for (const [index, run] of runs.entries()) {
      const planned = hour + run.minute * MINUTE_MS;
      if (planned >= from && planned < to) rows.push(boardRow(run, index, hour));
    }
  }
  return StationBoard.parse({
    station: { ...signalStation, stopPlaceIds: [INVENTED_STATION.id] },
    provider: "timetable",
    direction,
    at: iso(at),
    window: { from: iso(from), to: iso(to), minutes },
    total: rows.length,
    rows,
    nextCursor: null,
    realtime: { state: "current", knownAt: MADE_AT, ageSeconds: 5, rows: rows.length },
    notices: "included",
    timetableVersion: VERSION,
    sources: [],
  } satisfies StationBoard);
}

function warnings(at: number): unknown {
  return StationWarnings.parse({
    station: signalStation,
    at: iso(at),
    feedVersionId: 1,
    warnings: [{ ...warning, relation: "inside", heightRule: "no_limit", cells: [] }],
    outsideHeight: 0,
    sources: [signalSource],
    coverage,
  });
}

const MEASURED = [
  { parameter: "temperature_c", value: 11.5, unit: "°C", period: "instant" },
  { parameter: "precipitation_mm", value: 0.2, unit: "mm", period: "hour" },
  { parameter: "gust_m_s", value: 14, unit: "m/s", period: "hour" },
  { parameter: "snow_depth_cm", value: 0, unit: "cm", period: "day_reading" },
] as const;
const WEATHER_SITE = { id: 99_999, name: "Musterwetter", role: "band" } as const;

function weather(hour: number): unknown {
  return StationWeather.parse({
    station: signalStation,
    at: iso(hour),
    hour: iso(hour),
    feedVersionId: 1,
    values: MEASURED.map((measured) => ({
      ...measured,
      status: "value",
      quality: null,
      observedAt: iso(hour),
      site: { ...WEATHER_SITE, distanceM: 1200, heightDifferenceM: 5 },
      availableAt: iso(hour),
      markedBy: null,
    })),
    sources: [signalSource],
    coverage,
  });
}

function forecast(at: number): unknown {
  return StationForecast.parse({
    station: signalStation,
    at: iso(at),
    status: "forecast",
    point: {
      id: "X999",
      name: "Musterwetter",
      role: "band",
      distanceM: 1200,
      heightDifferenceM: 5,
      latitude: INVENTED_STATION.lat,
      longitude: INVENTED_STATION.lon,
    },
    run: { product: "MOSMIX_L", issuedAt: MADE_AT, fetchedAt: MADE_AT },
    hours: Array.from({ length: 24 }, (_, hour) => ({
      time: iso(hourOf(at) + (hour + 1) * HOUR_MS),
      temperatureC: 8 + (hour % 6),
      precipitationMm: hour % 5 === 0 ? 0.4 : 0,
      precipitationProbabilityPct: 20,
      windMS: 5,
      windDirectionDeg: 240,
      gustMS: 12,
      cloudCoverPct: 60,
      visibilityM: 20_000,
      sunshineS: 600,
      weatherCode: 3,
    })),
    sources: [signalSource],
  });
}

function notices(at: number): unknown {
  return StationNotices.parse({
    station: signalStation,
    at: iso(at),
    window: { from: iso(at - HOUR_MS), to: iso(at + 6 * HOUR_MS) },
    notices: [
      {
        neutral: false,
        kind: "delay_cause",
        causeCode: "infrastructure.signal",
        sourceCode: null,
        category: null,
        priority: null,
        validFrom: null,
        validTo: null,
        issuedAt: null,
        platform: null,
        route: null,
        messageCount: null,
        eva: 9_999_999,
        train: { category: "ICE", number: "9901", line: null },
        scheduledAt: "2026-10-25T15:09:00Z",
        firstSeenAt: "2026-10-25T14:00:00Z",
        lastSeenAt: "2026-10-25T14:59:00Z",
        endedAt: null,
        tripInstanceId: null,
        stopIndex: null,
        linkMethod: null,
        sourceId: "invented",
      },
    ],
    truncated: false,
    sources: [signalSource],
    coverage,
  });
}

/** No notice for the recorded train: a cause made up for a real run would be a false statement about it. */
function trainNotices(url: URL): unknown {
  return TrainNotices.parse({
    train: { id: RECORDED_TRAIN },
    at: iso(atOf(url)),
    notices: [],
    truncated: false,
    reach: null,
    sources: [],
    coverage,
  });
}

function facilities(at: number): unknown {
  return StationFacilities.parse({
    station: { ...signalStation, stadaNumber: 9999 },
    at: iso(at),
    facilities: ["ACTIVE", "INACTIVE"].map((state, index) => ({
      equipment: 99_990_001 + index,
      type: "ELEVATOR",
      state,
      missing: false,
      explanation: null,
      resumeOn: null,
      description: `Erfundener Aufzug ${index + 1}`,
      operator: "Beispielbahn",
      since: "2026-10-24T08:00:00Z",
      previousState: null,
      sourceId: "invented",
    })),
    sources: [signalSource],
    coverage,
  });
}

function sourceFixture(area: "stats" | "outlook", name: string): unknown {
  return JSON.parse(
    readFileSync(new URL(`../../src/${area}/fixtures/${name}.json`, import.meta.url), "utf8"),
  );
}

function networkStats(): StatsNetwork {
  return StatsNetwork.parse(sourceFixture("stats", "network-2025-11"));
}

function statsHead(url: URL) {
  const { freshness, generatedAt, categories } = networkStats();
  const from = url.searchParams.get("from") ?? DAY;
  return {
    freshness,
    generatedAt,
    categories,
    period: { from, to: url.searchParams.get("to") ?? from, days: 1 },
  };
}

/** A made-up rhythm: 18 hours on the first day of the period. */
function statsRhythm(url: URL): unknown {
  const head = statsHead(url);
  return StatsRhythm.parse({
    kind: "rhythm",
    ...head,
    land: null,
    station: url.searchParams.get("station"),
    cells: Array.from({ length: 18 }, (_, index) => ({
      day: head.period.from,
      hour: index + 5,
      stops: 100,
      cancelled: 2,
      observedArrivals: 90,
      under6: 60 + index,
      under16: 85,
    })),
  });
}

function statsStations(url: URL): unknown {
  return StatsStations.parse({
    kind: "stations",
    ...statsHead(url),
    land: null,
    stations: [
      { id: INVENTED_STATION.id, name: INVENTED_STATION.name, summary: networkStats().summary },
    ],
  });
}

/** The envelope of the recorded station statistics of src/stats with a made-up day and the invented station. */
function stationStats(url: URL): unknown {
  const envelope = sourceFixture("stats", "station-2025-11") as StatsStation;
  const from = url.searchParams.get("from") ?? DAY;
  return StatsStation.parse({
    ...envelope,
    period: { from, to: url.searchParams.get("to") ?? from, days: 1 },
    station: { id: INVENTED_STATION.id, name: INVENTED_STATION.name, landCode: null },
    byDay: [],
    byCategory: [],
    byOperator: [],
    byHour: Array.from({ length: 18 }, (_, index) => ({
      hour: index + 5,
      stops: 10,
      cancelled: 1,
      observedArrivals: 9,
      punctual6: 0.5 + (index % 5) / 10,
      meanDelayS: 120,
    })),
  });
}

const STATION_PARTS: Readonly<Record<string, (url: URL) => unknown>> = {
  "": () => SearchStation.parse(searchStation),
  "/board": board,
  "/warnings": (url) => warnings(atOf(url)),
  "/weather": (url) => weather(Date.parse(url.searchParams.get("hour") ?? MADE_AT)),
  "/weather/forecast": (url) => forecast(atOf(url)),
  "/notices": (url) => notices(atOf(url)),
  "/facilities": (url) => facilities(atOf(url)),
};

function mapStations(tier: number): unknown {
  const { id, name, lon, lat } = INVENTED_STATION;
  return MapStations.parse({
    tier,
    feedVersionId: 1,
    serviceDate: DAY,
    stations: tier === 1 ? [[id, name, lon, lat, 5, searchStation.trainsToday]] : [],
    sources: [{ id: "invented", name: CREDIT, licence, attribution: CREDIT }],
  });
}

function mapWarnings(url: URL): unknown {
  return MapWarnings.parse({
    at: iso(atOf(url)),
    warnings: [{ ...warning, level: 2, fromHeightM: null, toHeightM: null, area: warnedArea }],
    levels: [{ level: 2, area: warnedArea }],
    cellsNotDrawn: 0,
    geometryCredit: CREDIT,
    sources: [signalSource],
    recordedAt: MADE_AT,
    covered: true,
    reason: null,
  });
}

function mapWeather(url: URL): unknown {
  const { lon, lat } = INVENTED_STATION;
  return MapWeather.parse({
    at: iso(atOf(url)),
    hour: iso(hourOf(atOf(url))),
    sites: [[WEATHER_SITE.id, WEATHER_SITE.name, lon, lat, 110, 11.5, 14, 0.2]],
    sources: [signalSource],
  });
}

/** The middle of the made-up works, away from the tracks of the recorded trains. */
export const INVENTED_WORKS = { lon: 8.82, lat: 50.17 } as const;

function mapWorks(url: URL): unknown {
  const { lon, lat } = INVENTED_WORKS;
  return MapWorks.parse({
    at: iso(atOf(url)),
    notices: [
      {
        id: "00000000-0000-4000-8000-00000000e2e5",
        sourceId: signalSource.id,
        kind: "works",
        category: "construction",
        term: "Erfundene Bauarbeiten",
        effects: ["slower"],
        severe: true,
        lines: [9999],
        from: BEISPIELHEIM.name,
        to: TESTHAUSEN.name,
        startsAt: "2026-10-24T20:00:00Z",
        endsAt: "2026-10-26T04:00:00Z",
        windows: [],
        geometry: {
          type: "MultiLineString",
          coordinates: [
            [
              [lon - 0.02, lat],
              [lon + 0.02, lat],
            ],
          ],
        },
      },
    ],
    notPlaced: 0,
    sources: [signalSource],
    worksRecordedAt: MADE_AT,
    disruptionsRecordedAt: MADE_AT,
    covered: true,
  } satisfies MapWorks);
}

/** The registry entry of the transfer fixture and a made-up method that failed, so the record shows both groups. */
function forecastModels(): unknown {
  const { model, sources } = TransferSuccess.parse(sourceFixture("outlook", "transfer"));
  const { id, version, kind, title, state, sentence, window, gates } = model;
  const shown = { id, version, kind, title, state, sentence, window, gates, shown: 1, sources };
  return ForecastModels.parse({
    models: [
      shown,
      {
        ...shown,
        id: "invented-method",
        title: "Invented method",
        state: "not_shown",
        sentence: "This method is invented for a test.",
        gates: gates.map((gate) => ({ ...gate, result: "failed" })),
        shown: 0,
      },
    ],
  });
}

/** Two made-up stations within the reach of Musterstadt: one in 10 minutes, one in two hours with a change. */
function reach(url: URL): unknown {
  return ReachResponse.parse({
    from: { stopId: url.searchParams.get("from") ?? "", id: INVENTED_STATION.id },
    departAt: iso(reachDeparture(atOf(url))),
    maxMinutes: 360,
    stations: [
      [TESTHAUSEN.stopPlaceId, TESTHAUSEN.name, 8.82, 50.2, 10, 0],
      [BEISPIELHEIM.stopPlaceId, BEISPIELHEIM.name, 8.7, 51.5, 120, 1],
    ],
  } satisfies ReachResponse);
}

/** Musterstadt Hbf's answers for the long-named station: its trains run to a place as long, under a long operator. */
const LONG_NAMES: ReadonlyMap<string, string> = new Map([
  [INVENTED_STATION.id, LONG_STATION.stopPlaceId],
  [INVENTED_STATION.name, LONG_STATION.name],
  [TESTHAUSEN.stopPlaceId, LONG_END.stopPlaceId],
  [TESTHAUSEN.name, LONG_END.name],
  ["beispielbahn", LONG_OPERATOR.id],
  ["Beispielbahn", LONG_OPERATOR.name],
]);

function search(url: URL): unknown {
  const query = url.searchParams.get("q") ?? "";
  const found = foundLines(query);
  const long = query.length >= 3 && LONG_STATION.name.toLowerCase().startsWith(query.toLowerCase());
  if (found.length === 0 && !long && !/^muster/i.test(query)) return undefined;
  const station = long ? renamed(searchStation, LONG_NAMES) : searchStation;
  return SearchResponse.parse({
    query,
    serviceDate: DAY,
    timetableVersion: VERSION,
    results: found.length > 0 ? found : [station],
  });
}

/** Rendered hours for the day ruler; they play as hours in which no train runs (empty-hours.ts). */
function playbackWindows(): unknown {
  return {
    data: {
      windows: HOUR_STARTS.map((start) => ({
        start,
        end: start + 3600,
        revision: HOURS_REVISION,
        shapeEpoch: 3,
      })),
      limits: { windowSeconds: 3600, maxAgeSeconds: 34_560_000, settleSeconds: 900 },
    },
  };
}

/** A made-up ribbon of the 25-hour fixture day: figures up to `at`, one warning and one rise of the late share. */
function dayRibbon(url: URL): unknown {
  const start = Date.parse("2026-10-24T22:00:00Z");
  const at = url.searchParams.get("at") ?? "2026-10-25T14:00:00Z";
  const elapsed = Math.max(0, Math.min(100, Math.floor((Date.parse(at) - start) / 900_000) + 1));
  const quarter = (index: number) => ({
    running: 400 + index * 20,
    measured: 300 + index * 10,
    late: 30 + index * 2,
  });
  return DayRibbon.parse({
    date: DAY,
    at: new Date(at).toISOString(),
    start: new Date(start).toISOString(),
    stepSeconds: 900,
    quarters: Array.from({ length: 100 }, (_, index) => (index < elapsed ? quarter(index) : null)),
    elapsed,
    recorded: elapsed,
    marks: [
      {
        kind: "warning",
        at: "2026-10-25T07:00:00.000Z",
        edge: "begins",
        level: 2,
        eventCode: "52",
        names: [
          { language: "de-DE", name: "STURMBÖEN" },
          { language: "en", name: "gale-force gusts" },
        ],
      },
      {
        kind: "rise",
        at: "2026-10-25T11:00:00.000Z",
        to: "2026-10-25T12:00:00.000Z",
        from: quarter(52),
        until: quarter(56),
      },
    ],
    warningsRecorded: true,
    warningsCredit: "Quelle: Deutscher Wetterdienst",
  });
}

const STATION_NAME_IN_ANSWER = "Köln Hbf";

/** The objects part the service would build for the station answer, pointing at our station and its statistics. */
function withStationObjects(example: ExampleStream): ExampleStream {
  if (example.id !== "station-today.en") return example;
  const text = example.chunks
    .flatMap((chunk) => (chunk.type === "text-delta" ? [chunk.delta] : []))
    .join("");
  const start = text.indexOf(STATION_NAME_IN_ANSWER);
  const objects: AssistantChunk = {
    type: "data-objects",
    id: "objects",
    data: {
      items: [
        {
          kind: "station",
          id: INVENTED_STATION.id,
          label: STATION_NAME_IN_ANSWER,
          at: { start, end: start + STATION_NAME_IN_ANSWER.length, text: STATION_NAME_IN_ANSWER },
        },
        {
          kind: "stat",
          id: `station:${INVENTED_STATION.id}`,
          label: `Statistics of ${STATION_NAME_IN_ANSWER}`,
          at: null,
        },
      ],
    },
  };
  const facts = example.chunks.findIndex((chunk) => chunk.type === "data-facts");
  return {
    ...example,
    chunks: [...example.chunks.slice(0, facts + 1), objects, ...example.chunks.slice(facts + 1)],
  };
}

/** Two example streams of the contract package, composed there for tests; the one that opens a station opens ours. */
const ANSWERS: readonly ExampleStream[] = ["station-today.en", "network-today.de"].map((id) =>
  withStationObjects(
    withActions(EXAMPLES[id] as ExampleStream, (action) =>
      action.type === "openStation" && action.stationId === EXAMPLE_STATION
        ? { ...action, stationId: INVENTED_STATION.id }
        : action,
    ),
  ),
);

function capabilities(url: URL): unknown {
  const asked = url.searchParams.get("locale");
  return Capabilities.parse({
    version: 1,
    mode: "recorded",
    offReason: null,
    freeText: false,
    locale: LOCALES.find((locale) => locale === asked) ?? "en",
    languages: [...LOCALES],
    note: null,
    limits: { questionMaxChars: 2000, messagesMax: 40, questionsPerSession: 30 },
    suggestions: ANSWERS.map(({ questionId, question }) => ({
      id: questionId,
      text: question,
      needs: null,
      recorded: true,
    })),
  });
}

/** The answer stream for a chat request that names one of the suggested questions. */
export function assistantAnswer(body: string): ExampleStream | undefined {
  const { questionId } = JSON.parse(body) as { questionId?: unknown };
  return ANSWERS.find((example) => example.questionId === questionId);
}

const STATION_PATH = `/api/v1/stations/${INVENTED_STATION.id}`;
/** The data status: the API's present is the moment the invented data was made, the live engine silent. */
function apiStatus(): unknown {
  return {
    at: MADE_AT,
    live: { confirmedAt: null, frameAgeSeconds: null, staleAfterSeconds: 30, state: "down" },
    sources: [],
  };
}

const ROUTES: Readonly<Record<string, (url: URL) => unknown>> = {
  ...Object.fromEntries(
    Object.entries(STATION_PARTS).map(([part, answer]) => [`${STATION_PATH}${part}`, answer]),
  ),
  ...Object.fromEntries(
    [1, 2, 3, 4].map((tier) => [`/api/v1/map/stations/${tier}`, () => mapStations(tier)]),
  ),
  [`/api/v1/stats/stations/${INVENTED_STATION.id}`]: stationStats,
  ...Object.fromEntries(
    Object.entries(STATION_PARTS).map(([part, answer]) => [
      `/api/v1/stations/${LONG_STATION.stopPlaceId}${part}`,
      (url: URL) => renamed(answer(url), LONG_NAMES),
    ]),
  ),
  [`/api/v1/stats/stations/${LONG_STATION.stopPlaceId}`]: (url: URL) =>
    renamed(stationStats(url), LONG_NAMES),
  "/api/v1/status": apiStatus,
  "/api/v1/stats/today": networkStats,
  "/api/v1/stats/period": networkStats,
  "/api/v1/stats/rhythm": statsRhythm,
  "/api/v1/stats/stations": statsStations,
  "/api/v1/forecasts/outlook": () => NetworkOutlook.parse(sourceFixture("outlook", "network")),
  "/api/v1/forecasts/disruption-durations": () =>
    DisruptionDuration.parse(sourceFixture("outlook", "durations")),
  "/api/v1/forecasts/transfer": () => TransferSuccess.parse(sourceFixture("outlook", "transfer")),
  "/api/v1/forecasts/models": forecastModels,
  [`/api/v1/trains/${RECORDED_TRAIN}/notices`]: trainNotices,
  "/api/v1/weather-delay": () => WeatherDelay.parse(sourceFixture("outlook", "weather")),
  "/api/v1/map/warnings": mapWarnings,
  "/api/v1/map/weather": mapWeather,
  "/api/v1/map/works": mapWorks,
  ...LINE_ROUTES,
  [REACH_PATH]: reach,
  "/api/v1/search": search,
  "/playback/v1/windows": playbackWindows,
  [DAY_RIBBON_PATH]: dayRibbon,
  [ASSISTANT_PATHS.capabilities]: capabilities,
};

/** The invented answer to a read, or undefined where there is none. */
export function inventedAnswer(url: URL): unknown {
  return ROUTES[decodeURIComponent(url.pathname)]?.(url);
}
